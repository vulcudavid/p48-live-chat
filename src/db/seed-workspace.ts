import type { Pool } from "pg";
import { hashPassword, verifyPassword } from "../auth/password.js";

export const DEFAULT_WORKSPACE_SLUG = "camin-pilot";
export const DEFAULT_WORKSPACE_NAME = "Suport Cămin Studențesc (Pilot)";
export const DEFAULT_WORKSPACE_KEY = "camin-pilot";

export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  "https://app-camin-rehearsal.vercel.app",
  "http://localhost:*",
  "http://127.0.0.1:*",
] as const;

export interface CannedResponseSeed {
  slug: string;
  category: string;
  title: string;
  shortcut: string;
  body: string;
  quickPrompt: string;
  sortOrder: number;
}

export const DEFAULT_CANNED_RESPONSES: readonly CannedResponseSeed[] = [
  {
    slug: "echipament-defect",
    category: "Echipamente de rezervat",
    title: "Echipament defect (mașină spălat/uscat)",
    shortcut: "/echipament",
    body: "Am preluat sesizarea privind echipamentul (mașină de spălat/uscat). Echipamentul va fi marcat temporar indisponibil până la verificare; dacă necesită intervenția echipei tehnice, remedierea durează în medie 1–3 zile.",
    quickPrompt: "Vreau să semnalez o defecțiune la o mașină de spălat / uscat.",
    sortOrder: 1,
  },
  {
    slug: "consumabile",
    category: "Consumabile",
    title: "Consumabile (bec ars / detergent)",
    shortcut: "/consumabile",
    body: "Mulțumim pentru sesizare! Solicitarea pentru consumabile (bec ars / lipsă detergent) a fost încadrată ca intervenție rapidă și va fi remediată în aceeași zi (de regulă în câteva minute).",
    quickPrompt: "Semnalez lipsă consumabile (bec ars, detergent etc.).",
    sortOrder: 2,
  },
  {
    slug: "obiecte-generale",
    category: "Obiecte generale",
    title: "Defecțiune obiecte generale (uși, geamuri, toalete)",
    shortcut: "/obiecte",
    body: "Am înregistrat sesizarea pentru obiecte generale (uși, geamuri, toalete). Te rugăm să ne confirmi etajul / zona exactă pentru a o încadra pe prioritatea potrivită.",
    quickPrompt: "Am o problemă cu un obiect general (ușă, geam, toaletă).",
    sortOrder: 3,
  },
] as const;

function resolveAllowedOrigins(env: NodeJS.ProcessEnv): string[] {
  const extra = (env.WIDGET_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return Array.from(new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra]));
}

export async function seedPilotWorkspace(
  pool: Pool,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ workspaceId: string; membersEnrolled: number; cannedCount: number }> {
  const allowedOrigins = resolveAllowedOrigins(env);

  const wsResult = await pool.query<{ id: string }>(
    `INSERT INTO workspaces (slug, name, public_key, allowed_origins)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (slug) DO UPDATE SET
       name = EXCLUDED.name,
       public_key = EXCLUDED.public_key,
       allowed_origins = EXCLUDED.allowed_origins,
       updated_at = NOW()
     RETURNING id`,
    [DEFAULT_WORKSPACE_SLUG, DEFAULT_WORKSPACE_NAME, DEFAULT_WORKSPACE_KEY, allowedOrigins]
  );

  const workspaceId = wsResult.rows[0]?.id;
  if (!workspaceId) {
    throw new Error("Failed to upsert default pilot workspace");
  }

  const agent2Password = (env.SEED_AGENT2_PASSWORD ?? env.SEED_AGENT_PASSWORD ?? "").trim();
  if (agent2Password) {
    const agent2Email = "agent2@camin.local";
    const existing = await pool.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE email = $1",
      [agent2Email]
    );
    const existingHash = existing.rows[0]?.password_hash;
    const matches = existingHash ? await verifyPassword(agent2Password, existingHash) : false;
    const passwordHash = matches && existingHash ? existingHash : await hashPassword(agent2Password);

    await pool.query(
      `INSERT INTO users (email, name, role, password_hash, is_active)
       VALUES ($1, $2, 'agent', $3, TRUE)
       ON CONFLICT (email) DO UPDATE SET
         name = EXCLUDED.name,
         role = 'agent',
         password_hash = EXCLUDED.password_hash,
         is_active = TRUE,
         updated_at = NOW()`,
      [agent2Email, "Administrator Cămin (Agent 2)", passwordHash]
    );
  }

  const enrolledResult = await pool.query(
    `INSERT INTO workspace_members (workspace_id, user_id, role)
     SELECT $1, id, role
     FROM users
     WHERE is_active = TRUE
       AND role IN ('admin', 'supervizor', 'agent')
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [workspaceId]
  );

  for (const item of DEFAULT_CANNED_RESPONSES) {
    await pool.query(
      `INSERT INTO canned_responses (workspace_id, slug, category, title, shortcut, body, quick_prompt, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (workspace_id, slug) DO UPDATE SET
         category = EXCLUDED.category,
         title = EXCLUDED.title,
         shortcut = EXCLUDED.shortcut,
         body = EXCLUDED.body,
         quick_prompt = EXCLUDED.quick_prompt,
         sort_order = EXCLUDED.sort_order,
         updated_at = NOW()`,
      [
        workspaceId,
        item.slug,
        item.category,
        item.title,
        item.shortcut,
        item.body,
        item.quickPrompt,
        item.sortOrder,
      ]
    );
  }

  return {
    workspaceId,
    membersEnrolled: enrolledResult.rowCount ?? 0,
    cannedCount: DEFAULT_CANNED_RESPONSES.length,
  };
}
