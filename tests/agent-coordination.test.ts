import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { WebSocket } from "ws";
import { buildApp } from "../src/app.js";
import { renderCannedTemplate } from "../src/chat/service.js";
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

describe("Multi-agent coordination: presence, exclusive claim, transfer & internal note isolation", () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
    await seedUsers(pool, seedEnv);
    const { workspaceId } = await seedPilotWorkspace(pool, seedEnv);
    await pool.query(
      `UPDATE conversations SET assigned_agent_id = NULL WHERE workspace_id = $1`,
      [workspaceId]
    );
    await pool.query(
      `UPDATE workspace_members
       SET presence_status = 'online', max_concurrent_chats = 3
       WHERE workspace_id = $1`,
      [workspaceId]
    );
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
  ): Promise<{ cookie: string; userId: string; name: string }> {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { user: { id: string; name: string } };
    const setCookie = res.headers["set-cookie"];
    const header = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    return {
      cookie: header!.split(";")[0]!,
      userId: body.user.id,
      name: body.user.name,
    };
  }

  async function createVisitorConv(
    app: Awaited<ReturnType<typeof buildApp>>,
    initialMessage: string
  ): Promise<{ conversationId: string; visitorToken: string }> {
    const res = await app.inject({
      method: "POST",
      url: `/api/widget/conversations?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
      headers: { origin: "https://app-camin-rehearsal.vercel.app" },
      payload: {
        category: "Echipamente",
        initialMessage,
        clientMsgId: randomUUID(),
        forceNew: true,
        autoRoute: false,
      },
    });
    expect(res.statusCode).toBe(201);
    const data = res.json() as {
      visitorToken: string;
      conversation: { id: string };
    };
    return {
      conversationId: data.conversation.id,
      visitorToken: data.visitorToken,
    };
  }

  it("enforces exclusive claim and blocks public replies from another agent until transfer", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    try {
      const agent1 = await loginAs(app, "agent@p48.local", seedEnv.SEED_AGENT_PASSWORD!);
      const agent2 = await loginAs(app, "agent2@camin.local", seedEnv.SEED_AGENT2_PASSWORD!);

      const { conversationId } = await createVisitorConv(app, "Bună, mașina 2 nu pornește");

      // Agent 1 claims conversation
      const claim1 = await app.inject({
        method: "POST",
        url: `/api/conversations/${conversationId}/claim`,
        headers: { cookie: agent1.cookie },
      });
      expect(claim1.statusCode).toBe(200);
      expect(claim1.json().conversation.assignedAgentId).toBe(agent1.userId);

      // Agent 2 cannot claim the already-claimed conversation
      const claim2 = await app.inject({
        method: "POST",
        url: `/api/conversations/${conversationId}/claim`,
        headers: { cookie: agent2.cookie },
      });
      expect(claim2.statusCode).toBe(409);

      // Agent 2 cannot send a public reply over Agent 1's claimed conversation
      const blockedReply = await app.inject({
        method: "POST",
        url: `/api/conversations/${conversationId}/messages`,
        headers: { cookie: agent2.cookie },
        payload: { body: "Răspuns neautorizat peste coleg", clientMsgId: randomUUID() },
      });
      expect(blockedReply.statusCode).toBe(409);

      // Agent 1 transfers conversation to Agent 2 with updated category
      const transferRes = await app.inject({
        method: "POST",
        url: `/api/conversations/${conversationId}/transfer`,
        headers: { cookie: agent1.cookie },
        payload: { targetAgentId: agent2.userId, category: "Instalații" },
      });
      expect(transferRes.statusCode).toBe(200);
      const transferBody = transferRes.json() as {
        conversation: { assignedAgentId: string; category: string };
        systemMessage: { senderType: string; body: string };
      };
      expect(transferBody.conversation.assignedAgentId).toBe(agent2.userId);
      expect(transferBody.conversation.category).toBe("Instalații");
      expect(transferBody.systemMessage.senderType).toBe("system");

      // Now Agent 2 can send a public reply
      const allowedReply = await app.inject({
        method: "POST",
        url: `/api/conversations/${conversationId}/messages`,
        headers: { cookie: agent2.cookie },
        payload: { body: "Am preluat sesizarea dvs.", clientMsgId: randomUUID() },
      });
      expect(allowedReply.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });

  it("updates presence status and enforces max_concurrent_chats limit on claim", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    try {
      const agent1 = await loginAs(app, "agent@p48.local", seedEnv.SEED_AGENT_PASSWORD!);

      // Set presence to ocupat and limit to 1 concurrent chat
      const presenceRes = await app.inject({
        method: "PATCH",
        url: "/api/agents/me/presence",
        headers: { cookie: agent1.cookie },
        payload: { presenceStatus: "ocupat", maxConcurrentChats: 1 },
      });
      expect(presenceRes.statusCode).toBe(200);
      expect(presenceRes.json().agent.presenceStatus).toBe("ocupat");
      expect(presenceRes.json().agent.maxConcurrentChats).toBe(1);

      // Clear any previous open assignments for agent1 in test DB so count starts at 0
      await pool.query(
        `UPDATE conversations SET assigned_agent_id = NULL WHERE assigned_agent_id = $1`,
        [agent1.userId]
      );

      const conv1 = await createVisitorConv(app, "Întrebare 1");
      const conv2 = await createVisitorConv(app, "Întrebare 2");

      const firstClaim = await app.inject({
        method: "POST",
        url: `/api/conversations/${conv1.conversationId}/claim`,
        headers: { cookie: agent1.cookie },
      });
      expect(firstClaim.statusCode).toBe(200);

      const secondClaim = await app.inject({
        method: "POST",
        url: `/api/conversations/${conv2.conversationId}/claim`,
        headers: { cookie: agent1.cookie },
      });
      expect(secondClaim.statusCode).toBe(409);

      const agentsRes = await app.inject({
        method: "GET",
        url: "/api/agents",
        headers: { cookie: agent1.cookie },
      });
      expect(agentsRes.statusCode).toBe(200);
      const agentsList = agentsRes.json().agents as Array<{
        userId: string;
        presenceStatus: string;
        activeConversationsCount: number;
      }>;
      const me = agentsList.find((a) => a.userId === agent1.userId);
      expect(me?.presenceStatus).toBe("ocupat");
      expect(me?.activeConversationsCount).toBe(1);

      // Restore default limit
      await app.inject({
        method: "PATCH",
        url: "/api/agents/me/presence",
        headers: { cookie: agent1.cookie },
        payload: { presenceStatus: "online", maxConcurrentChats: 3 },
      });
    } finally {
      await app.close();
    }
  });

  it("isolates internal_note messages from /api/widget/* REST and visitor WebSocket", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace(/^http/, "ws");

    let visitorWs: WebSocket | undefined;
    try {
      const agent1 = await loginAs(app, "agent@p48.local", seedEnv.SEED_AGENT_PASSWORD!);
      const { conversationId, visitorToken } = await createVisitorConv(
        app,
        "Bec ars pe hol"
      );

      // Connect visitor WebSocket
      visitorWs = new WebSocket(
        `${wsBase}/ws?role=visitor&workspaceKey=${DEFAULT_WORKSPACE_KEY}&visitorToken=${encodeURIComponent(visitorToken)}&conversationId=${conversationId}`,
        { headers: { origin: "https://app-camin-rehearsal.vercel.app" } }
      );
      await new Promise<void>((resolve, reject) => {
        visitorWs!.once("open", () => resolve());
        visitorWs!.once("error", (err) => reject(err));
      });

      const receivedByVisitor: string[] = [];
      visitorWs.on("message", (raw) => {
        receivedByVisitor.push(raw.toString());
      });

      // Agent sends an internal note
      const noteText = "SECRET_INTERNAL_NOTE_DO_NOT_LEAK";
      const noteRes = await app.inject({
        method: "POST",
        url: `/api/conversations/${conversationId}/messages`,
        headers: { cookie: agent1.cookie },
        payload: {
          body: noteText,
          isInternalNote: true,
          clientMsgId: randomUUID(),
        },
      });
      expect(noteRes.statusCode).toBe(201);
      expect(noteRes.json().message.senderType).toBe("internal_note");

      // Wait briefly to confirm WS did NOT broadcast internal_note to visitor
      await new Promise((r) => setTimeout(r, 150));
      expect(receivedByVisitor.some((m) => m.includes(noteText))).toBe(false);

      // Agent CAN see internal note in dashboard API
      const agentConvRes = await app.inject({
        method: "GET",
        url: `/api/conversations/${conversationId}`,
        headers: { cookie: agent1.cookie },
      });
      expect(agentConvRes.statusCode).toBe(200);
      const agentMessages = agentConvRes.json().messages as Array<{
        senderType: string;
        body: string;
      }>;
      expect(agentMessages.some((m) => m.senderType === "internal_note" && m.body === noteText)).toBe(true);

      // Public widget REST endpoint MUST NOT return internal_note
      const widgetMessagesRes = await app.inject({
        method: "GET",
        url: `/api/widget/conversations/${conversationId}/messages?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
        headers: {
          origin: "https://app-camin-rehearsal.vercel.app",
          "x-visitor-token": visitorToken,
        },
      });
      expect(widgetMessagesRes.statusCode).toBe(200);
      const widgetMessages = widgetMessagesRes.json().messages as Array<{
        senderType: string;
        body: string;
      }>;
      expect(widgetMessages.some((m) => m.senderType === "internal_note" || m.body === noteText)).toBe(false);

      // Resuming conversation via POST /api/widget/conversations MUST NOT leak internal_note
      const resumeRes = await app.inject({
        method: "POST",
        url: `/api/widget/conversations?workspaceKey=${DEFAULT_WORKSPACE_KEY}`,
        headers: { origin: "https://app-camin-rehearsal.vercel.app" },
        payload: { visitorToken },
      });
      expect(resumeRes.statusCode).toBe(200);
      const resumedMessages = resumeRes.json().messages as Array<{
        senderType: string;
        body: string;
      }>;
      expect(resumedMessages.some((m) => m.senderType === "internal_note" || m.body === noteText)).toBe(false);
    } finally {
      visitorWs?.close();
      await app.close();
    }
  });

  it("substitutes {{agent_name}} and {{category}} in canned response templates", () => {
    const rendered = renderCannedTemplate(
      "Bună, sunt {{agent_name}} și am preluat tichetul din categoria {{category}}.",
      { agentName: "Agent Cămin", category: "Consumabile" }
    );
    expect(rendered).toBe(
      "Bună, sunt Agent Cămin și am preluat tichetul din categoria Consumabile."
    );
  });
});
