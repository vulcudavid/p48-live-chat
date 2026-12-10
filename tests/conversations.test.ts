import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { WebSocket } from "ws";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { seedUsers } from "../src/db/seed.js";
import {
  DEFAULT_WORKSPACE_KEY,
  seedPilotWorkspace,
} from "../src/db/seed-workspace.js";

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

function waitForEvent(
  ws: WebSocket,
  predicate: (frame: { type: string; payload?: Record<string, unknown> }) => boolean,
  timeoutMs = 3000
): Promise<{ type: string; payload?: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for WebSocket event"));
    }, timeoutMs);

    const onMessage = (raw: Buffer | string) => {
      try {
        const parsed = JSON.parse(raw.toString()) as {
          type: string;
          payload?: Record<string, unknown>;
        };
        if (predicate(parsed)) {
          cleanup();
          resolve(parsed);
        }
      } catch {
        // ignore non-json
      }
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const cleanup = () => {
      clearTimeout(timer);
      ws.off("message", onMessage);
      ws.off("error", onError);
    };

    ws.on("message", onMessage);
    ws.on("error", onError);
  });
}

describe("Module 1: Real-time conversations, widget MVP, multi-agent and origin allowlist", () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
    await seedUsers(pool, seedEnv);
    await seedPilotWorkspace(pool, seedEnv);
  });

  afterAll(async () => {
    await pool.end();
  });

  function createTestConfig() {
    return loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-session-secret-minimum-32-chars",
    });
  }

  async function loginAs(
    app: Awaited<ReturnType<typeof buildApp>>,
    email: string,
    password: string
  ): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password },
    });
    expect(res.statusCode).toBe(200);
    const setCookie = res.headers["set-cookie"];
    const header = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    return header!.split(";")[0]!;
  }

  it("seeds pilot workspace idempotently with 2+ real agents and 3 interview canned responses", async () => {
    const first = await seedPilotWorkspace(pool, seedEnv);
    const second = await seedPilotWorkspace(pool, seedEnv);
    expect(first.workspaceId).toBe(second.workspaceId);
    expect(second.cannedCount).toBe(3);

    const agentsRes = await pool.query<{ email: string }>(
      `SELECT u.email
       FROM workspace_members wm
       JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id = $1 AND u.role = 'agent'
       ORDER BY u.email`,
      [second.workspaceId]
    );
    expect(agentsRes.rows.map((r) => r.email).sort()).toEqual([
      "agent2@camin.local",
      "agent@p48.local",
    ]);

    const cannedRes = await pool.query<{ slug: string }>(
      `SELECT slug FROM canned_responses WHERE workspace_id = $1 ORDER BY sort_order`,
      [second.workspaceId]
    );
    expect(cannedRes.rows.map((r) => r.slug)).toEqual([
      "echipament-defect",
      "consumabile",
      "obiecte-generale",
    ]);
  });

  it("serves Shadow DOM widget bundle under 50 KB on GET /widget.js", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });

    const res = await app.inject({ method: "GET", url: "/widget.js" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/javascript");
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(res.body).toContain("attachShadow");
    expect(Buffer.byteLength(res.body, "utf8")).toBeLessThan(50 * 1024);

    await app.close();
  });

  it("enforces per-workspace Origin allowlist on CORS preflight, bootstrap, and conversation creation", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });

    const allowedVercel = await app.inject({
      method: "GET",
      url: `/api/widget/bootstrap?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
      headers: { origin: "https://app-camin-rehearsal.vercel.app" },
    });
    expect(allowedVercel.statusCode).toBe(200);
    expect(allowedVercel.headers["access-control-allow-origin"]).toBe(
      "https://app-camin-rehearsal.vercel.app"
    );
    expect(allowedVercel.json().cannedResponses).toHaveLength(3);

    const allowedLocal = await app.inject({
      method: "OPTIONS",
      url: `/api/widget/conversations?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
      headers: { origin: "http://localhost:8080" },
    });
    expect(allowedLocal.statusCode).toBe(204);
    expect(allowedLocal.headers["access-control-allow-origin"]).toBe(
      "http://localhost:8080"
    );

    const rejectedBootstrap = await app.inject({
      method: "GET",
      url: `/api/widget/bootstrap?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
      headers: { origin: "https://evil.example.com" },
    });
    expect(rejectedBootstrap.statusCode).toBe(403);
    expect(rejectedBootstrap.headers["access-control-allow-origin"]).toBeUndefined();

    const rejectedPost = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
      headers: { origin: "https://app-camin-rehearsal.vercel.app.evil.com" },
      payload: { initialMessage: "Test" },
    });
    expect(rejectedPost.statusCode).toBe(403);
    expect(rejectedPost.headers["access-control-allow-origin"]).toBeUndefined();

    await app.close();
  });

  it("persists widget conversations, deduplicates messages, supports priority/status & multi-agent replies", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const agent1Cookie = await loginAs(
      app,
      "agent@p48.local",
      seedEnv.SEED_AGENT_PASSWORD!
    );
    const agent2Cookie = await loginAs(
      app,
      "agent2@camin.local",
      seedEnv.SEED_AGENT2_PASSWORD!
    );
    const visitorCookie = await loginAs(
      app,
      "vizitator@p48.local",
      seedEnv.SEED_VISITOR_PASSWORD!
    );

    const forbiddenForVisitor = await app.inject({
      method: "GET",
      url: "/api/conversations",
      headers: { cookie: visitorCookie },
    });
    expect(forbiddenForVisitor.statusCode).toBe(403);

    const createRes = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
      headers: { origin: "https://app-camin-rehearsal.vercel.app" },
      payload: {
        category: "Echipamente de rezervat",
        pageUrl: "https://app-camin-rehearsal.vercel.app/echipamente",
        initialMessage: "Mașina de spălat nr. 2 nu stoarce.",
        clientMsgId: "msg-init-1",
        autoRoute: false,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    const convId = created.conversation.id as string;
    const visitorToken = created.visitorToken as string;
    expect(created.conversation.priority).toBe("normală");
    expect(created.conversation.unreadAgentCount).toBe(1);
    expect(created.messages).toHaveLength(1);
    expect(created.messages[0].seq).toBe(1);

    // Duplicate clientMsgId on visitor message endpoint is deduplicated cleanly
    const msgClientId = randomUUID();
    const firstMsg = await app.inject({
      method: "POST",
      url: `/api/widget/conversations/${convId}/messages?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
      headers: {
        origin: "https://app-camin-rehearsal.vercel.app",
        "x-visitor-token": visitorToken,
      },
      payload: { body: "Se oprește la minutul 10.", clientMsgId: msgClientId },
    });
    expect(firstMsg.statusCode).toBe(201);
    expect(firstMsg.json().message.seq).toBe(2);

    const dupMsg = await app.inject({
      method: "POST",
      url: `/api/widget/conversations/${convId}/messages?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
      headers: {
        origin: "https://app-camin-rehearsal.vercel.app",
        "x-visitor-token": visitorToken,
      },
      payload: { body: "Se oprește la minutul 10.", clientMsgId: msgClientId },
    });
    expect(dupMsg.statusCode).toBe(200);
    expect(dupMsg.json().deduplicated).toBe(true);
    expect(dupMsg.json().message.seq).toBe(2);

    // Agent 1 opens conversation (clears unread) and updates priority
    const agentGet = await app.inject({
      method: "GET",
      url: `/api/conversations/${convId}`,
      headers: { cookie: agent1Cookie },
    });
    expect(agentGet.statusCode).toBe(200);
    expect(agentGet.json().conversation.unreadAgentCount).toBe(0);
    expect(agentGet.json().messages).toHaveLength(2);

    const invalidPriority = await app.inject({
      method: "PATCH",
      url: `/api/conversations/${convId}`,
      headers: { cookie: agent1Cookie },
      payload: { priority: "critica" },
    });
    expect(invalidPriority.statusCode).toBe(400);

    const urgentPatch = await app.inject({
      method: "PATCH",
      url: `/api/conversations/${convId}`,
      headers: { cookie: agent1Cookie },
      payload: { priority: "urgentă" },
    });
    expect(urgentPatch.statusCode).toBe(200);
    expect(urgentPatch.json().conversation.priority).toBe("urgentă");

    // Agent 2 replies and marks resolved
    const agent2Reply = await app.inject({
      method: "POST",
      url: `/api/conversations/${convId}/messages`,
      headers: { cookie: agent2Cookie },
      payload: {
        body: "Am scos temporar mașina din funcțiune și am chemat echipa tehnică.",
        clientMsgId: randomUUID(),
      },
    });
    expect(agent2Reply.statusCode).toBe(201);
    expect(agent2Reply.json().message.seq).toBe(3);

    const resolveRes = await app.inject({
      method: "PATCH",
      url: `/api/conversations/${convId}`,
      headers: { cookie: agent2Cookie },
      payload: { status: "resolved" },
    });
    expect(resolveRes.statusCode).toBe(200);
    expect(resolveRes.json().conversation.status).toBe("resolved");

    // Visitor reloads history and sees all 3 messages in seq order
    const reloadRes = await app.inject({
      method: "GET",
      url: `/api/widget/conversations/${convId}/messages?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
      headers: {
        origin: "https://app-camin-rehearsal.vercel.app",
        "x-visitor-token": visitorToken,
      },
    });
    expect(reloadRes.statusCode).toBe(200);
    expect(reloadRes.json().messages.map((m: { seq: number }) => m.seq)).toEqual([1, 2, 3]);

    await app.close();
  });

  it("delivers real-time WebSocket messages Visitor <-> Agent, syncs missed messages, and rejects bad origins on /ws", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const baseWs = address.replace(/^http:/, "ws:");

    const agentCookie = await loginAs(
      app,
      "agent@p48.local",
      seedEnv.SEED_AGENT_PASSWORD!
    );

    const createRes = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
      headers: { origin: "https://app-camin-rehearsal.vercel.app" },
      payload: { initialMessage: "Salut de pe Vercel!", clientMsgId: randomUUID(), autoRoute: false },
    });
    const { visitorToken, conversation } = createRes.json();

    // Disallowed origin on /ws upgrade is rejected with 403
    await expect(
      new Promise<void>((resolve, reject) => {
        const badWs = new WebSocket(
          `${baseWs}/ws?role=visitor&workspaceKey=${DEFAULT_WORKSPACE_KEY}&visitorToken=${encodeURIComponent(
            visitorToken
          )}&conversationId=${conversation.id}`,
          { headers: { origin: "https://evil.example.com" } }
        );
        badWs.on("unexpected-response", (_req, res) => {
          expect(res.statusCode).toBe(403);
          resolve();
        });
        badWs.on("open", () => {
          badWs.close();
          reject(new Error("Should not have opened"));
        });
      })
    ).resolves.toBeUndefined();

    // Connect Agent WS and Visitor WS
    const agentWs = new WebSocket(`${baseWs}/ws?role=agent`, {
      headers: { cookie: agentCookie },
    });
    await waitForEvent(agentWs, (f) => f.type === "connected");

    const visitorWs = new WebSocket(
      `${baseWs}/ws?role=visitor&workspaceKey=${DEFAULT_WORKSPACE_KEY}&visitorToken=${encodeURIComponent(
        visitorToken
      )}&conversationId=${conversation.id}`,
      { headers: { origin: "https://app-camin-rehearsal.vercel.app" } }
    );
    await waitForEvent(visitorWs, (f) => f.type === "connected");

    // Visitor sends via WS -> Agent receives message:new
    const agentReceives = waitForEvent(
      agentWs,
      (f) =>
        f.type === "message:new" &&
        (f.payload?.message as { body?: string } | undefined)?.body === "Mesaj live WS"
    );
    visitorWs.send(
      JSON.stringify({
        type: "chat:send",
        payload: { body: "Mesaj live WS", clientMsgId: randomUUID() },
      })
    );
    await agentReceives;

    // Agent replies via WS -> Visitor receives message:new
    const visitorReceives = waitForEvent(
      visitorWs,
      (f) =>
        f.type === "message:new" &&
        (f.payload?.message as { body?: string } | undefined)?.body === "Răspuns live agent"
    );
    agentWs.send(
      JSON.stringify({
        type: "chat:send",
        payload: {
          conversationId: conversation.id,
          body: "Răspuns live agent",
          clientMsgId: randomUUID(),
        },
      })
    );
    await visitorReceives;

    // Visitor requests chat:sync afterSeq=1 -> gets seq 2 & 3
    const syncRes = waitForEvent(visitorWs, (f) => f.type === "chat:sync");
    visitorWs.send(JSON.stringify({ type: "chat:sync", payload: { afterSeq: 1 } }));
    const synced = await syncRes;
    const syncedMsgs = synced.payload?.messages as Array<{ seq: number }>;
    expect(syncedMsgs.map((m) => m.seq)).toEqual([2, 3]);

    visitorWs.close();
    agentWs.close();
    await app.close();
  });
});
