import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";
import {
  recordAgentHeartbeat,
  type Clock,
} from "../src/chat/presence-monitor.js";
import { addMessage, listMessages } from "../src/chat/service.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { seedUsers } from "../src/db/seed.js";
import { seedPilotWorkspace } from "../src/db/seed-workspace.js";
import { runWorkerTick } from "../src/worker.js";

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

describe("Simulated-time agent disconnect failover without context loss on PostgreSQL (REQ-T02, REQ-W02, REQ-D03)", () => {
  let pool: Pool;
  let workspaceId: string;
  const wsKey = `failover-test-${randomUUID().slice(0, 8)}`;
  let agent1Id: string;
  let agent2Id: string;
  let agent2Name: string;

  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
    await seedUsers(pool, seedEnv);
    await seedPilotWorkspace(pool, seedEnv);

    const wsRes = await pool.query<{ id: string }>(
      `INSERT INTO workspaces (slug, name, public_key, allowed_origins)
       VALUES ($1, 'Failover Test Workspace', $2, $3)
       RETURNING id`,
      [wsKey, wsKey, ["https://app-camin-rehearsal.vercel.app"]]
    );
    workspaceId = wsRes.rows[0]!.id;

    const u1 = await pool.query<{ id: string }>(`SELECT id FROM users WHERE email = 'agent@p48.local'`);
    const u2 = await pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM users WHERE email = 'agent2@camin.local'`
    );
    agent1Id = u1.rows[0]!.id;
    agent2Id = u2.rows[0]!.id;
    agent2Name = u2.rows[0]!.name;

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, presence_status, max_concurrent_chats)
       VALUES ($1, $2, 'agent', 'online', 3), ($1, $3, 'agent', 'online', 3)`,
      [workspaceId, agent1Id, agent2Id]
    );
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

  it("evicts abruptly disconnected agent after simulated timeout, transfers conversation to online agent2 with system message, and preserves full history", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";

    let nowMs = Date.UTC(2026, 11, 10, 11, 0, 0);
    const clock: Clock = { now: () => new Date(nowMs) };

    // Both agents start online with fresh heartbeats at t=0
    await recordAgentHeartbeat(pool, workspaceId, agent1Id, clock);
    await recordAgentHeartbeat(pool, workspaceId, agent2Id, clock);

    // Create visitor conversation (routed to one of them, then ensure agent1 holds it)
    const createRes = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${wsKey}`,
      headers: { origin },
      payload: {
        initialMessage: "Mașina de spălat nr. 4 afișează eroare E03.",
        clientMsgId: "failover-init-1",
        autoRoute: false,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { visitorToken, conversation } = createRes.json();

    // Assign conversation to agent1 and exchange messages + internal note
    await pool.query(`UPDATE conversations SET assigned_agent_id = $1 WHERE id = $2`, [
      agent1Id,
      conversation.id,
    ]);
    await addMessage(pool, {
      conversationId: conversation.id,
      senderType: "agent",
      senderUserId: agent1Id,
      senderName: "Agent 1",
      body: "Verific imediat eroarea E03.",
      clientMsgId: "failover-ag1-msg",
    });
    await addMessage(pool, {
      conversationId: conversation.id,
      senderType: "internal_note",
      senderUserId: agent1Id,
      senderName: "Agent 1",
      body: "Notă internă: tehnicianul a fost anunțat.",
      clientMsgId: "failover-note-1",
    });

    // At t=25s, agent2 sends a heartbeat, while agent1 disconnected abruptly (no heartbeat)
    nowMs += 25_000;
    await recordAgentHeartbeat(pool, workspaceId, agent2Id, clock);

    // Before timeout (t=25s), worker tick does NOT evict agent1 in this workspace
    await runWorkerTick(pool, { clock, timeoutMs: 30_000 });
    const m1Before = await pool.query<{ presence_status: string }>(
      `SELECT presence_status FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, agent1Id]
    );
    expect(m1Before.rows[0]?.presence_status).toBe("online");

    // Advance simulated clock to t=35s -> agent1 exceeds 30s timeout; agent2 is still fresh (10s old)
    nowMs += 10_000;
    await runWorkerTick(pool, { clock, timeoutMs: 30_000 });

    // 1. agent1 is now 'pauză' (evicted from routing)
    const m1Res = await pool.query<{ presence_status: string }>(
      `SELECT presence_status FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, agent1Id]
    );
    expect(m1Res.rows[0]?.presence_status).toBe("pauză");

    // 2. Conversation was automatically reassigned to agent2
    const convRes = await pool.query<{ assigned_agent_id: string | null }>(
      `SELECT assigned_agent_id FROM conversations WHERE id = $1`,
      [conversation.id]
    );
    expect(convRes.rows[0]?.assigned_agent_id).toBe(agent2Id);

    // 3. Full history is preserved + system transfer message was inserted
    const allMsgs = await listMessages(pool, conversation.id, 0, { includeInternal: true });
    expect(allMsgs.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(allMsgs[3]?.senderType).toBe("system");
    expect(allMsgs[3]?.body).toBe(`Te-am transferat la ${agent2Name} pentru a continua discuția.`);

    // 4. Visitor sees history + transfer message (without internal_note)
    const widgetMsgsRes = await app.inject({
      method: "GET",
      url: `/api/widget/conversations/${conversation.id}/messages?workspaceKey=${wsKey}`,
      headers: {
        origin,
        "x-visitor-token": visitorToken,
      },
    });
    expect(widgetMsgsRes.statusCode).toBe(200);
    const widgetMsgs = widgetMsgsRes.json().messages as Array<{ seq: number; body: string; senderType: string }>;
    expect(widgetMsgs.map((m) => m.seq)).toEqual([1, 2, 4]);
    expect(widgetMsgs.some((m) => m.senderType === "internal_note")).toBe(false);

    // 5. New incoming conversation routes only to agent2 (agent1 is out of routing)
    const newConvRes = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${wsKey}`,
      headers: { origin },
      payload: {
        initialMessage: "Întrebare nouă după deconectarea agentului 1",
        clientMsgId: "failover-new-1",
      },
    });
    expect(newConvRes.statusCode).toBe(201);
    expect(newConvRes.json().conversation.assignedAgentId).toBe(agent2Id);

    // 6. If agent2 also times out (t + 35s), conversations return to queue with system notice
    nowMs += 35_000;
    await runWorkerTick(pool, { clock, timeoutMs: 30_000 });
    const convAfterAllOffline = await pool.query<{ assigned_agent_id: string | null }>(
      `SELECT assigned_agent_id FROM conversations WHERE id = $1`,
      [conversation.id]
    );
    expect(convAfterAllOffline.rows[0]?.assigned_agent_id).toBeNull();

    const msgsAfterQueueFallback = await listMessages(pool, conversation.id);
    expect(msgsAfterQueueFallback[msgsAfterQueueFallback.length - 1]?.body).toContain(
      "repusă în coadă"
    );

    await app.close();
  });
});
