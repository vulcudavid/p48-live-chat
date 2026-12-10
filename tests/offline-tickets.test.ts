import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { seedUsers } from "../src/db/seed.js";
import { seedPilotWorkspace } from "../src/db/seed-workspace.js";
import { listConversationEmails } from "../src/notifications/email.js";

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

describe("Offline tickets & email notifications E2E + security (REQ-M06, REQ-D04)", () => {
  let pool: Pool;
  let workspaceId: string;
  const wsKey = `offline-test-${randomUUID().slice(0, 8)}`;
  let agent1Id: string;

  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
    await seedUsers(pool, seedEnv);
    await seedPilotWorkspace(pool, seedEnv);

    const wsRes = await pool.query<{ id: string }>(
      `INSERT INTO workspaces (slug, name, public_key, allowed_origins)
       VALUES ($1, 'Offline Test WS', $2, $3)
       RETURNING id`,
      [wsKey, wsKey, ["https://app-camin-rehearsal.vercel.app"]]
    );
    workspaceId = wsRes.rows[0]!.id;

    const u1 = await pool.query<{ id: string }>(`SELECT id FROM users WHERE email = 'agent@p48.local'`);
    agent1Id = u1.rows[0]!.id;

    // Agent is on 'pauză' -> workspace is offline
    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, presence_status, max_concurrent_chats)
       VALUES ($1, $2, 'agent', 'pauză', 3)`,
      [workspaceId, agent1Id]
    );
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM workspaces WHERE id = $1`, [workspaceId]);
    await pool.end();
  });

  function createTestConfig(overrides: Record<string, string> = {}) {
    return loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-session-secret-minimum-32-chars",
      ...overrides,
    });
  }

  async function loginAsAgent(app: Awaited<ReturnType<typeof buildApp>>): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "agent@p48.local", password: seedEnv.SEED_AGENT_PASSWORD! },
    });
    expect(res.statusCode).toBe(200);
    const setCookie = res.headers["set-cookie"];
    const header = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    return header!.split(";")[0]!;
  }

  it("rejects header-injection emails and rate-limits POST /api/widget/offline-tickets", async () => {
    const app = await buildApp({
      config: createTestConfig({ WIDGET_RATE_LIMIT_MAX: "2" }),
      pool,
    });
    const headers = {
      origin: "https://app-camin-rehearsal.vercel.app",
      "x-forwarded-for": "203.0.113.77",
    };

    const badEmailRes = await app.inject({
      method: "POST",
      url: `/api/widget/offline-tickets?workspaceKey=${wsKey}`,
      headers,
      payload: {
        email: "victim@example.com\r\nBcc: attacker@evil.com",
        message: "Test header injection",
      },
    });
    expect(badEmailRes.statusCode).toBe(400);

    const malformedRes = await app.inject({
      method: "POST",
      url: `/api/widget/offline-tickets?workspaceKey=${wsKey}`,
      headers,
      payload: {
        email: "not-an-email",
        message: "Test malformed",
      },
    });
    expect(malformedRes.statusCode).toBe(400);

    // 3rd request from same IP hits rate limit (max=2)
    const rateLimitedRes = await app.inject({
      method: "POST",
      url: `/api/widget/offline-tickets?workspaceKey=${wsKey}`,
      headers,
      payload: {
        email: "student@example.com",
        message: "Rate limit check",
      },
    });
    expect(rateLimitedRes.statusCode).toBe(429);

    await app.close();
  });

  it("creates offline_ticket when no agents are online, sends confirmation email, and emails visitor on agent reply (E2E)", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";

    // 0. /widget.js stays < 50 KB and contains offline ticket support
    const widgetRes = await app.inject({ method: "GET", url: "/widget.js" });
    expect(widgetRes.statusCode).toBe(200);
    expect(Buffer.byteLength(widgetRes.body, "utf8")).toBeLessThan(50 * 1024);
    expect(widgetRes.body).toContain("/api/widget/offline-tickets");

    // 1. Bootstrap reports isOffline: true
    const bootRes = await app.inject({
      method: "GET",
      url: `/api/widget/bootstrap?workspaceKey=${wsKey}`,
      headers: { origin },
    });
    expect(bootRes.statusCode).toBe(200);
    expect(bootRes.json().isOffline).toBe(true);

    // 2. Visitor creates offline ticket
    const ticketRes = await app.inject({
      method: "POST",
      url: `/api/widget/offline-tickets?workspaceKey=${wsKey}`,
      headers: { origin },
      payload: {
        email: "student.camin@example.com",
        visitorName: "Camera 312",
        category: "Obiecte generale",
        message: "Geamul de pe hol nu se închide complet.",
        clientMsgId: "off-e2e-1",
      },
    });
    expect(ticketRes.statusCode).toBe(201);
    const ticketBody = ticketRes.json();
    expect(ticketBody.conversation.status).toBe("offline_ticket");
    expect(ticketBody.emailDelivery.status).toBe("queued");

    const convId = ticketBody.conversation.id as string;

    // Verify confirmation email in email_outbox
    const emailsAfterCreate = await listConversationEmails(pool, convId);
    expect(emailsAfterCreate).toHaveLength(1);
    expect(emailsAfterCreate[0]).toMatchObject({
      recipientEmail: "student.camin@example.com",
      kind: "ticket_confirmation",
    });
    expect(emailsAfterCreate[0]!.bodyText).toContain("Geamul de pe hol nu se închide complet.");

    // 3. Agent logs into dashboard (temporarily ensure agent1's default workspace or use direct DB/dashboard)
    // Note: agent@p48.local's default workspace is camin-pilot, so let's verify dashboard reply on a camin-pilot offline ticket too
    const agentCookie = await loginAsAgent(app);
    const pilotTicketRes = await app.inject({
      method: "POST",
      url: "/api/widget/offline-tickets?workspaceKey=camin-pilot",
      headers: { origin },
      payload: {
        email: "pilot.visitor@example.com",
        message: "Mașina de uscat 2 este oprită.",
        clientMsgId: "off-pilot-1",
      },
    });
    expect(pilotTicketRes.statusCode).toBe(201);
    const pilotConvId = pilotTicketRes.json().conversation.id as string;

    // Agent filters offline_ticket conversations
    const listRes = await app.inject({
      method: "GET",
      url: "/api/conversations?status=offline_ticket",
      headers: { cookie: agentCookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(
      listRes.json().conversations.some((c: { id: string }) => c.id === pilotConvId)
    ).toBe(true);

    // Internal note does NOT trigger an email
    const noteRes = await app.inject({
      method: "POST",
      url: `/api/conversations/${pilotConvId}/messages`,
      headers: { cookie: agentCookie },
      payload: {
        body: "Notă internă: verificăm siguranța.",
        isInternalNote: true,
        clientMsgId: "off-note-1",
      },
    });
    expect(noteRes.statusCode).toBe(201);
    expect(noteRes.json().emailNotification).toBeNull();

    // Agent public reply triggers agent_reply email to visitor
    const replyRes = await app.inject({
      method: "POST",
      url: `/api/conversations/${pilotConvId}/messages`,
      headers: { cookie: agentCookie },
      payload: {
        body: "Am repornit uscătorul 2, îl poți folosi acum.",
        clientMsgId: "off-reply-1",
      },
    });
    expect(replyRes.statusCode).toBe(201);
    expect(replyRes.json().emailNotification).toMatchObject({
      deliveryMode: "outbox",
      status: "queued",
    });

    const pilotEmails = await listConversationEmails(pool, pilotConvId);
    expect(pilotEmails.map((e) => e.kind)).toEqual(["ticket_confirmation", "agent_reply"]);
    expect(pilotEmails[1]?.recipientEmail).toBe("pilot.visitor@example.com");
    expect(pilotEmails[1]?.bodyText).toContain("Am repornit uscătorul 2, îl poți folosi acum.");

    await app.close();
  });
});
