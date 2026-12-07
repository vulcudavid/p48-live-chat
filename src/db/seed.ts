import { pathToFileURL } from "node:url";
import type { Pool } from "pg";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { loadConfig } from "../config.js";
import { createPool } from "./pool.js";
import { seedPilotWorkspace } from "./seed-workspace.js";

export type UserRole = "admin" | "supervizor" | "agent" | "vizitator";

export interface SeedAccountSpec {
  email: string;
  name: string;
  role: UserRole;
  envVar: string;
}

export const SEED_ACCOUNTS: readonly SeedAccountSpec[] = [
  { email: "admin@p48.local", name: "Administrator P48", role: "admin", envVar: "SEED_ADMIN_PASSWORD" },
  { email: "supervizor@p48.local", name: "Supervizor P48", role: "supervizor", envVar: "SEED_SUPERVISOR_PASSWORD" },
  { email: "agent@p48.local", name: "Agent P48", role: "agent", envVar: "SEED_AGENT_PASSWORD" },
  { email: "vizitator@p48.local", name: "Vizitator P48", role: "vizitator", envVar: "SEED_VISITOR_PASSWORD" },
] as const;

export async function seedUsers(
  pool: Pool,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ upserted: number }> {
  const resolved = SEED_ACCOUNTS.map((account) => {
    const password = (env[account.envVar] ?? "").trim();
    if (!password) {
      throw new Error(`Missing required seed password env var: ${account.envVar}`);
    }
    return { ...account, password };
  });

  let upserted = 0;

  for (const account of resolved) {
    const existing = await pool.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE email = $1",
      [account.email]
    );

    const existingHash = existing.rows[0]?.password_hash;
    const passwordMatches = existingHash ? await verifyPassword(account.password, existingHash) : false;
    const passwordHash = passwordMatches && existingHash ? existingHash : await hashPassword(account.password);

    await pool.query(
      `INSERT INTO users (email, name, role, password_hash, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       ON CONFLICT (email) DO UPDATE SET
         name = EXCLUDED.name,
         role = EXCLUDED.role,
         password_hash = EXCLUDED.password_hash,
         is_active = TRUE,
         updated_at = NOW()`,
      [account.email, account.name, account.role, passwordHash]
    );
    upserted += 1;
  }

  return { upserted };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  try {
    const result = await seedUsers(pool);
    const workspaceResult = await seedPilotWorkspace(pool);
    console.log(
      `Seed complete. Upserted ${result.upserted} role accounts, workspace ${workspaceResult.workspaceId}, ${workspaceResult.cannedCount} canned responses.`
    );
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error("Seed failed:", err);
    process.exit(1);
  });
}
