import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";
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

describe("Visitor optional identification and history in widget & dashboard (REQ-M01)", () => {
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

  it("supports optional visitorName identification (sanitized) and keeps /widget.js under 50 KB", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";

    const widgetRes = await app.inject({ method: "GET", url: "/widget.js" });
    expect(widgetRes.statusCode).toBe(200);
    expect(Buffer.byteLength(widgetRes.body, "utf8")).toBeLessThan(50 * 1024);
    expect(widgetRes.body).toContain("/api/widget/history");
    expect(widgetRes.body).toContain("visitorName");

    // Identified visitor with XSS attempt in label
    const namedRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        visitorName: "Student <b>Etaj 2</b>",
        initialMessage: "Mașina de spălat 1 nu pornește",
        clientMsgId: "vh-named-1",
      },
    });
    expect(namedRes.statusCode).toBe(201);
    const namedBody = namedRes.json();
    expect(namedBody.conversation.visitorLabel).toContain("Student Etaj 2");
    expect(namedBody.conversation.visitorLabel).not.toContain("<b>");

    // Anonymous visitor without visitorName
    const anonRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        initialMessage: "Întrebare anonimă",
        clientMsgId: "vh-anon-1",
      },
    });
    expect(anonRes.statusCode).toBe(201);
    expect(anonRes.json().conversation.visitorLabel).toMatch(/^Vizitator #[0-9A-F]{4}$/);

    await app.close();
  });

  it("returns visitor history in GET /api/widget/history (without internal notes) and in dashboard GET /api/conversations/:id", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";
    const agentCookie = await loginAsAgent(app);

    // 1. Visitor starts first conversation
    const firstRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        visitorName: "Camera 105",
        category: "Consumabile",
        initialMessage: "Nu mai este detergent",
        clientMsgId: "vh-hist-1",
      },
    });
    expect(firstRes.statusCode).toBe(201);
    const { visitorToken, conversation: conv1 } = firstRes.json();

    // Agent adds an internal note and resolves conv1
    const noteRes = await app.inject({
      method: "POST",
      url: `/api/conversations/${conv1.id}/messages`,
      headers: { cookie: agentCookie },
      payload: {
        body: "Notă internă confidențială",
        isInternalNote: true,
        clientMsgId: "vh-note-1",
      },
    });
    expect(noteRes.statusCode).toBe(201);

    const resolveRes = await app.inject({
      method: "PATCH",
      url: `/api/conversations/${conv1.id}`,
      headers: { cookie: agentCookie },
      payload: { status: "resolved" },
    });
    expect(resolveRes.statusCode).toBe(200);

    // 2. Same visitor starts a second conversation
    const secondRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        visitorToken,
        visitorName: "Camera 105",
        category: "Obiecte generale",
        initialMessage: "Ușa de la intrare scârțâie",
        clientMsgId: "vh-hist-2",
      },
    });
    expect(secondRes.statusCode).toBe(201);
    const conv2 = secondRes.json().conversation;
    expect(conv2.id).not.toBe(conv1.id);

    // 3. Widget history endpoint returns both conversations, excluding internal_note
    const widgetHistRes = await app.inject({
      method: "GET",
      url: "/api/widget/history?workspaceKey=camin-pilot",
      headers: {
        origin,
        "x-visitor-token": visitorToken,
      },
    });
    expect(widgetHistRes.statusCode).toBe(200);
    const widgetHist = widgetHistRes.json();
    expect(widgetHist.conversations.length).toBeGreaterThanOrEqual(2);
    const histConv1 = widgetHist.conversations.find((c: { id: string }) => c.id === conv1.id);
    expect(histConv1).toBeTruthy();
    expect(histConv1.status).toBe("resolved");
    expect(histConv1.messages.some((m: { senderType: string }) => m.senderType === "internal_note")).toBe(false);
    expect(histConv1.messages.some((m: { body: string }) => m.body.includes("Nu mai este detergent"))).toBe(true);

    // 4. Dashboard conversation detail includes visitorHistory (previous conversations)
    const dashDetailRes = await app.inject({
      method: "GET",
      url: `/api/conversations/${conv2.id}`,
      headers: { cookie: agentCookie },
    });
    expect(dashDetailRes.statusCode).toBe(200);
    const dashDetail = dashDetailRes.json();
    expect(Array.isArray(dashDetail.visitorHistory)).toBe(true);
    expect(dashDetail.visitorHistory.some((c: { id: string }) => c.id === conv1.id)).toBe(true);
    expect(dashDetail.visitorHistory.some((c: { id: string }) => c.id === conv2.id)).toBe(false);

    await app.close();
  });
});
