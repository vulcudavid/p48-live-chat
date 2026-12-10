import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";
import {
  processAgentHeartbeatTimeouts,
  recordAgentHeartbeat,
  type Clock,
} from "../src/chat/presence-monitor.js";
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

describe("Agent heartbeat monitoring & simulated-clock presence timeout (REQ-T02)", () => {
  let pool: Pool;
  let workspaceId: string;
  const wsKey = `hb-test-${randomUUID().slice(0, 8)}`;
  let agent1Id: string;

  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
    await seedUsers(pool, seedEnv);
    await seedPilotWorkspace(pool, seedEnv);

    const wsRes = await pool.query<{ id: string }>(
      `INSERT INTO workspaces (slug, name, public_key, allowed_origins)
       VALUES ($1, 'Heartbeat Test WS', $2, $3)
       RETURNING id`,
      [wsKey, wsKey, ["https://app-camin-rehearsal.vercel.app"]]
    );
    workspaceId = wsRes.rows[0]!.id;

    const u1 = await pool.query<{ id: string }>(`SELECT id FROM users WHERE email = 'agent@p48.local'`);
    agent1Id = u1.rows[0]!.id;

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, presence_status, max_concurrent_chats)
       VALUES ($1, $2, 'agent', 'online', 3)`,
      [workspaceId, agent1Id]
    );
  });

  afterAll(async () => {
    await pool.query(`UPDATE workspace_members SET last_heartbeat_at = NULL WHERE user_id = $1`, [
      agent1Id,
    ]);
    await pool.query(`DELETE FROM workspaces WHERE id = $1`, [workspaceId]);
    await pool.end();
  });

  it("evicts an agent from online routing when simulated clock advances past heartbeat timeout", async () => {
    let nowMs = Date.UTC(2026, 11, 10, 10, 0, 0);
    const clock: Clock = { now: () => new Date(nowMs) };

    // Agent records heartbeat at t=0
    await recordAgentHeartbeat(pool, workspaceId, agent1Id, clock);

    // At t=20s (< 30s timeout), agent stays online
    nowMs += 20_000;
    const beforeTimeout = await processAgentHeartbeatTimeouts(pool, {
      timeoutMs: 30_000,
      clock,
    });
    expect(beforeTimeout.timedOutAgents.some((a) => a.userId === agent1Id && a.workspaceId === workspaceId)).toBe(false);

    // At t=35s (>= 30s timeout), agent is evicted to 'pauză'
    nowMs += 15_000;
    const afterTimeout = await processAgentHeartbeatTimeouts(pool, {
      timeoutMs: 30_000,
      clock,
    });
    expect(afterTimeout.timedOutAgents.some((a) => a.userId === agent1Id && a.workspaceId === workspaceId)).toBe(true);

    const memberRes = await pool.query<{ presence_status: string }>(
      `SELECT presence_status FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, agent1Id]
    );
    expect(memberRes.rows[0]?.presence_status).toBe("pauză");
  });

  it("exposes POST /api/agents/me/heartbeat for authenticated agents", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-session-secret-minimum-32-chars",
    });
    const app = await buildApp({ config, pool });

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "agent@p48.local", password: seedEnv.SEED_AGENT_PASSWORD! },
    });
    expect(loginRes.statusCode).toBe(200);
    const setCookie = loginRes.headers["set-cookie"];
    const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)!.split(";")[0]!;

    const hbRes = await app.inject({
      method: "POST",
      url: "/api/agents/me/heartbeat",
      headers: { cookie },
    });
    expect(hbRes.statusCode).toBe(200);
    expect(hbRes.json().ok).toBe(true);
    expect(typeof hbRes.json().lastHeartbeatAt).toBe("string");

    await app.close();
  });
});
