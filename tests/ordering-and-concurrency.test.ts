import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { WebSocket } from "ws";
import { buildApp } from "../src/app.js";
import { addMessage, listMessages } from "../src/chat/service.js";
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

    const onMessage = (raw: WebSocket.RawData) => {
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
        // ignore malformed frames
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

describe("Message ordering (seq), deduplication (client_msg_id), WS chat:sync & concurrency on PostgreSQL (REQ-T01, REQ-W01, REQ-D02)", () => {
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

  it("1. assigns strict monotonic contiguous seq under parallel message writes (independent of client order)", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";

    const createRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        initialMessage: "Mesaj inițial",
        clientMsgId: "ord-init-1",
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { conversation } = createRes.json();

    // Send 5 messages concurrently in parallel
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        addMessage(pool, {
          conversationId: conversation.id,
          senderType: "visitor",
          senderName: conversation.visitorLabel,
          body: `Mesaj paralel ${n}`,
          clientMsgId: `ord-par-${n}`,
        })
      )
    );

    const seqs = results.map((r) => r.message.seq).sort((a, b) => a - b);
    expect(seqs).toEqual([2, 3, 4, 5, 6]);

    const listed = await listMessages(pool, conversation.id);
    expect(listed.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6]);

    await app.close();
  });

  it("2. deduplicates retried client_msg_id on REST and parallel addMessage without incrementing seq", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";

    const createRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        initialMessage: "Start dedup",
        clientMsgId: "dedup-init-1",
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { visitorToken, conversation } = createRes.json();

    // Fire 3 concurrent REST POSTs with the exact same clientMsgId
    const responses = await Promise.all(
      [0, 1, 2].map(() =>
        app.inject({
          method: "POST",
          url: `/api/widget/conversations/${conversation.id}/messages`,
          headers: {
            origin,
            "x-workspace-key": "camin-pilot",
            "x-visitor-token": visitorToken,
          },
          payload: {
            body: "Mesaj retrimis de 3 ori",
            clientMsgId: "dedup-same-id-1",
          },
        })
      )
    );

    const statusCodes = responses.map((r) => r.statusCode).sort((a, b) => a - b);
    expect(statusCodes).toEqual([200, 200, 201]);

    const msgIds = new Set(responses.map((r) => r.json().message.id));
    expect(msgIds.size).toBe(1);

    const msgSeqs = new Set(responses.map((r) => r.json().message.seq));
    expect(msgSeqs).toEqual(new Set([2]));

    const listed = await listMessages(pool, conversation.id);
    expect(listed.length).toBe(2);

    await app.close();
  });

  it("3. deduplicates retried clientMsgId over WebSocket chat:send and broadcasts once", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");
    const origin = "https://app-camin-rehearsal.vercel.app";

    const createRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        initialMessage: "WS dedup start",
        clientMsgId: "ws-dedup-init",
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { visitorToken, conversation } = createRes.json();

    const ws = new WebSocket(
      `${wsBase}/ws?role=visitor&workspaceKey=camin-pilot&visitorToken=${encodeURIComponent(visitorToken)}&conversationId=${encodeURIComponent(conversation.id)}`,
      { headers: { origin } }
    );
    await waitForEvent(ws, (f) => f.type === "connected");

    // First send
    const ack1Promise = waitForEvent(ws, (f) => f.type === "message:ack");
    ws.send(JSON.stringify({ type: "chat:send", payload: { body: "Mesaj WS", clientMsgId: "ws-dup-1" } }));
    const ack1 = await ack1Promise;
    expect(ack1.payload?.deduplicated).toBe(false);
    const firstMsg = ack1.payload?.message as { id: string; seq: number };

    // Duplicate retry
    const ack2Promise = waitForEvent(ws, (f) => f.type === "message:ack");
    ws.send(JSON.stringify({ type: "chat:send", payload: { body: "Mesaj WS", clientMsgId: "ws-dup-1" } }));
    const ack2 = await ack2Promise;
    expect(ack2.payload?.deduplicated).toBe(true);
    const secondMsg = ack2.payload?.message as { id: string; seq: number };
    expect(secondMsg.id).toBe(firstMsg.id);
    expect(secondMsg.seq).toBe(firstMsg.seq);

    ws.close();
    await app.close();
  });

  it("4. resynchronizes missed messages in strict seq order via chat:sync after WebSocket reconnect (excluding internal_note)", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");
    const origin = "https://app-camin-rehearsal.vercel.app";
    const agentCookie = await loginAs(app, "agent@p48.local", seedEnv.SEED_AGENT_PASSWORD!);

    const createRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        initialMessage: "Primul mesaj",
        clientMsgId: "sync-init-1",
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { visitorToken, conversation } = createRes.json();

    // Connect, then disconnect visitor
    const ws1 = new WebSocket(
      `${wsBase}/ws?role=visitor&workspaceKey=camin-pilot&visitorToken=${encodeURIComponent(visitorToken)}&conversationId=${encodeURIComponent(conversation.id)}`,
      { headers: { origin } }
    );
    await waitForEvent(ws1, (f) => f.type === "connected");
    ws1.close();

    // While visitor is offline, agent sends 2 public replies and 1 internal note
    await app.inject({
      method: "POST",
      url: `/api/conversations/${conversation.id}/messages`,
      headers: { cookie: agentCookie },
      payload: { body: "Răspuns offline 1", clientMsgId: "sync-ag-1" },
    });
    await app.inject({
      method: "POST",
      url: `/api/conversations/${conversation.id}/messages`,
      headers: { cookie: agentCookie },
      payload: { body: "Notă internă secretă", isInternalNote: true, clientMsgId: "sync-note-1" },
    });
    await app.inject({
      method: "POST",
      url: `/api/conversations/${conversation.id}/messages`,
      headers: { cookie: agentCookie },
      payload: { body: "Răspuns offline 2", clientMsgId: "sync-ag-2" },
    });

    // Reconnect and request chat:sync afterSeq=1
    const ws2 = new WebSocket(
      `${wsBase}/ws?role=visitor&workspaceKey=camin-pilot&visitorToken=${encodeURIComponent(visitorToken)}&conversationId=${encodeURIComponent(conversation.id)}`,
      { headers: { origin } }
    );
    await waitForEvent(ws2, (f) => f.type === "connected");

    const syncPromise = waitForEvent(ws2, (f) => f.type === "chat:sync");
    ws2.send(JSON.stringify({ type: "chat:sync", payload: { afterSeq: 1 } }));
    const syncFrame = await syncPromise;

    const synced = syncFrame.payload?.messages as Array<{ seq: number; body: string; senderType: string }>;
    expect(synced.map((m) => m.body)).toEqual(["Răspuns offline 1", "Răspuns offline 2"]);
    expect(synced[0]!.seq).toBeLessThan(synced[1]!.seq);
    expect(synced.some((m) => m.senderType === "internal_note")).toBe(false);

    ws2.close();
    await app.close();
  });

  it("5. delivers offline-buffered messages once in order upon reconnect even with out-of-order retries", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");
    const origin = "https://app-camin-rehearsal.vercel.app";

    const createRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        initialMessage: "Online init",
        clientMsgId: "off-init-1",
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { visitorToken, conversation } = createRes.json();

    const ws = new WebSocket(
      `${wsBase}/ws?role=visitor&workspaceKey=camin-pilot&visitorToken=${encodeURIComponent(visitorToken)}&conversationId=${encodeURIComponent(conversation.id)}`,
      { headers: { origin } }
    );
    await waitForEvent(ws, (f) => f.type === "connected");

    // Simulate flushing offline queue + accidental retry of already-sent initial message
    const queue = [
      { body: "Online init", clientMsgId: "off-init-1" },
      { body: "Offline 1", clientMsgId: "off-msg-1" },
      { body: "Offline 2", clientMsgId: "off-msg-2" },
      { body: "Offline 1", clientMsgId: "off-msg-1" },
    ];

    for (const item of queue) {
      const ackP = waitForEvent(ws, (f) => f.type === "message:ack" && f.payload?.clientMsgId === item.clientMsgId);
      ws.send(JSON.stringify({ type: "chat:send", payload: item }));
      await ackP;
    }

    const syncP = waitForEvent(ws, (f) => f.type === "chat:sync");
    ws.send(JSON.stringify({ type: "chat:sync", payload: { afterSeq: 0 } }));
    const syncFrame = await syncP;

    const msgs = syncFrame.payload?.messages as Array<{ seq: number; body: string }>;
    expect(msgs.map((m) => [m.seq, m.body])).toEqual([
      [1, "Online init"],
      [2, "Offline 1"],
      [3, "Offline 2"],
    ]);

    ws.close();
    await app.close();
  });

  it("6. enforces atomic exclusive claim under parallel race condition between two agents (one 200, one 409)", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";

    const agent1Cookie = await loginAs(app, "agent@p48.local", seedEnv.SEED_AGENT_PASSWORD!);
    const agent2Cookie = await loginAs(app, "agent2@camin.local", seedEnv.SEED_AGENT2_PASSWORD!);

    await Promise.all([
      app.inject({
        method: "PATCH",
        url: "/api/agents/me/presence",
        headers: { cookie: agent1Cookie },
        payload: { presenceStatus: "online", maxConcurrentChats: 50 },
      }),
      app.inject({
        method: "PATCH",
        url: "/api/agents/me/presence",
        headers: { cookie: agent2Cookie },
        payload: { presenceStatus: "online", maxConcurrentChats: 50 },
      }),
    ]);

    const createRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        initialMessage: "Cursă preluare paralelă",
        clientMsgId: "race-claim-1",
        autoRoute: false,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { conversation } = createRes.json();

    // Both agents attempt to claim the exact same conversation simultaneously
    const [res1, res2] = await Promise.all([
      app.inject({
        method: "POST",
        url: `/api/conversations/${conversation.id}/claim`,
        headers: { cookie: agent1Cookie },
      }),
      app.inject({
        method: "POST",
        url: `/api/conversations/${conversation.id}/claim`,
        headers: { cookie: agent2Cookie },
      }),
    ]);

    const statuses = [res1.statusCode, res2.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const loserCookie = res1.statusCode === 409 ? agent1Cookie : agent2Cookie;
    const loserReply = await app.inject({
      method: "POST",
      url: `/api/conversations/${conversation.id}/messages`,
      headers: { cookie: loserCookie },
      payload: { body: "Încercare peste coleg", clientMsgId: "race-reply-1" },
    });
    expect(loserReply.statusCode).toBe(409);

    await app.close();
  });

  it("7. isolates per-conversation seq counters across concurrent conversations", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";

    const [c1Res, c2Res] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/widget/conversations",
        headers: { origin },
        payload: { workspaceKey: "camin-pilot", initialMessage: "Conv A 1", clientMsgId: "iso-a-1" },
      }),
      app.inject({
        method: "POST",
        url: "/api/widget/conversations",
        headers: { origin },
        payload: { workspaceKey: "camin-pilot", initialMessage: "Conv B 1", clientMsgId: "iso-b-1" },
      }),
    ]);

    const c1 = c1Res.json().conversation;
    const c2 = c2Res.json().conversation;

    await Promise.all([
      addMessage(pool, { conversationId: c1.id, senderType: "visitor", senderName: c1.visitorLabel, body: "Conv A 2", clientMsgId: "iso-a-2" }),
      addMessage(pool, { conversationId: c2.id, senderType: "visitor", senderName: c2.visitorLabel, body: "Conv B 2", clientMsgId: "iso-b-2" }),
    ]);

    const [m1, m2] = await Promise.all([
      listMessages(pool, c1.id),
      listMessages(pool, c2.id),
    ]);

    expect(m1.map((m) => m.seq)).toEqual([1, 2]);
    expect(m2.map((m) => m.seq)).toEqual([1, 2]);

    await app.close();
  });
});
