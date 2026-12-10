import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";
import { updateAgentSkills } from "../src/chat/service.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { seedUsers } from "../src/db/seed.js";
import { seedPilotWorkspace } from "../src/db/seed-workspace.js";

const dbUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgrespassword@localhost:5432/p48_test";

const seedEnv: NodeJS.ProcessEnv = {
  SEED_ADMIN_PASSWORD: "AdminPassword!123",
  SEED_SUPERVISOR_PASSWORD: "SupervisorPassword!123",
  SEED_AGENT_PASSWORD: "AgentPassword!123",
  SEED_AGENT2_PASSWORD: "Agent2Password!123",
  SEED_VISITOR_PASSWORD: "VisitorPassword!123",
};

describe("PostgreSQL routing integration: department/load, queue fallback, returning priority & historical wait estimate (REQ-M05, REQ-W03, REQ-W04)", () => {
  let pool: Pool;
  let workspaceId: string;
  const wsKey = `routing-test-${randomUUID().slice(0, 8)}`;
  let agent1Id: string;
  let agent2Id: string;

  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
    await seedUsers(pool, seedEnv);
    await seedPilotWorkspace(pool, seedEnv);

    const wsRes = await pool.query<{ id: string }>(
      `INSERT INTO workspaces (slug, name, public_key, allowed_origins)
       VALUES ($1, 'Routing Test Workspace', $2, $3)
       RETURNING id`,
      [wsKey, wsKey, ["https://app-camin-rehearsal.vercel.app"]]
    );
    workspaceId = wsRes.rows[0]!.id;

    const u1 = await pool.query<{ id: string }>(`SELECT id FROM users WHERE email = 'agent@p48.local'`);
    const u2 = await pool.query<{ id: string }>(`SELECT id FROM users WHERE email = 'agent2@camin.local'`);
    agent1Id = u1.rows[0]!.id;
    agent2Id = u2.rows[0]!.id;

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, presence_status, max_concurrent_chats)
       VALUES ($1, $2, 'agent', 'online', 1), ($1, $3, 'agent', 'online', 1)
       ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      [workspaceId, agent1Id, agent2Id]
    );

    await updateAgentSkills(pool, workspaceId, agent1Id, ["Echipamente de rezervat"]);
    await updateAgentSkills(pool, workspaceId, agent2Id, ["Consumabile"]);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM workspaces WHERE id = $1`, [workspaceId]);
    await pool.end();
  });

  function createTestConfig() {
    return loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-session-secret-minimum-32-chars",
    });
  }

  it("routes by inferred department/skill and least load, then falls back to queue when agents are full", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";

    // Seed historical wait samples (~60s and ~120s -> weighted around ~100s)
    await pool.query(
      `INSERT INTO conversations (workspace_id, visitor_token_hash, visitor_label, status, created_at, first_agent_response_at)
       VALUES
         ($1, 'hist-1', 'Hist 1', 'resolved', NOW() - INTERVAL '120 seconds', NOW() - INTERVAL '60 seconds'),
         ($1, 'hist-2', 'Hist 2', 'resolved', NOW() - INTERVAL '120 seconds', NOW())`,
      [workspaceId]
    );

    // 1. Message about "bec ars" -> inferred Consumabile -> routed to agent2
    const res1 = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${wsKey}`,
      headers: { origin },
      payload: {
        pageUrl: "https://app-camin-rehearsal.vercel.app/consumabile",
        initialMessage: "Bec ars pe holul etaj 1",
        clientMsgId: "rt-1",
      },
    });
    expect(res1.statusCode).toBe(201);
    const body1 = res1.json();
    expect(body1.conversation.category).toBe("Consumabile");
    expect(body1.conversation.assignedAgentId).toBe(agent2Id);
    expect(body1.routing.queued).toBe(false);

    // 2. Message about "mașină de spălat" -> inferred Echipamente de rezervat -> routed to agent1
    const res2 = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${wsKey}`,
      headers: { origin },
      payload: {
        initialMessage: "Mașina de spălat 3 s-a blocat",
        clientMsgId: "rt-2",
      },
    });
    expect(res2.statusCode).toBe(201);
    const body2 = res2.json();
    expect(body2.conversation.category).toBe("Echipamente de rezervat");
    expect(body2.conversation.assignedAgentId).toBe(agent1Id);
    expect(body2.routing.queued).toBe(false);

    // 3. Both agents are now at max_concurrent_chats=1 -> third conversation enters queue with historical wait estimate
    const res3 = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${wsKey}`,
      headers: { origin },
      payload: {
        initialMessage: "Altă problemă nouă",
        clientMsgId: "rt-3",
      },
    });
    expect(res3.statusCode).toBe(201);
    const body3 = res3.json();
    expect(body3.conversation.assignedAgentId).toBeNull();
    expect(body3.routing).toMatchObject({
      queued: true,
      queuePosition: 1,
    });
    expect(body3.routing.estimatedWaitSeconds).toBeGreaterThanOrEqual(60);
    expect(body3.routing.estimatedWaitSeconds).toBeLessThanOrEqual(150);

    // Security check (Pasul F): routing payload must NOT expose internal agent IDs, emails, or counts
    const routingKeys = Object.keys(body3.routing);
    expect(routingKeys.sort()).toEqual(["category", "estimatedWaitSeconds", "queuePosition", "queued"]);

    await app.close();
  });

  it("prioritizes returning visitors ahead of new visitors in the queue (REQ-W03)", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";

    // Create an earlier resolved conversation for a visitor so they are recognized as returning
    const priorRes = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${wsKey}`,
      headers: { origin },
      payload: {
        initialMessage: "Conversație anterioară",
        clientMsgId: "rt-prior-1",
      },
    });
    expect(priorRes.statusCode).toBe(201);
    const { visitorToken: returningToken, conversation: priorConv } = priorRes.json();
    await pool.query(`UPDATE conversations SET status = 'resolved' WHERE id = $1`, [priorConv.id]);

    // Ensure both agents are full (already 1 open conv each from test 1, or verify)
    // Now returning visitor enters queue -> should get position #1 ahead of existing queued entry!
    const retRes = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${wsKey}`,
      headers: { origin },
      payload: {
        visitorToken: returningToken,
        initialMessage: "Revin cu o întrebare",
        clientMsgId: "rt-ret-1",
        forceNew: true,
      },
    });
    expect(retRes.statusCode).toBe(201);
    const retBody = retRes.json();
    expect(retBody.routing.queued).toBe(true);
    expect(retBody.routing.queuePosition).toBe(1);

    await app.close();
  });
});
