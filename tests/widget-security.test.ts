import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { seedUsers } from "../src/db/seed.js";
import { seedPilotWorkspace } from "../src/db/seed-workspace.js";
import { renderDashboardHtml } from "../src/ui/dashboard-html.js";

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

describe("Widget security, rate limiting, XSS sanitization and <50KB budget (REQ-T03)", () => {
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

  it("serves /widget.js under 50 KB and stores no sensitive data in localStorage (REQ-T03)", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const res = await app.inject({ method: "GET", url: "/widget.js" });

    expect(res.statusCode).toBe(200);
    const byteLength = Buffer.byteLength(res.body, "utf8");
    expect(byteLength).toBeGreaterThan(1000);
    expect(byteLength).toBeLessThan(50 * 1024);

    // Ensure localStorage only stores opaque session metadata, never PII/secrets/messages
    const storageMatches = res.body.match(/localStorage\.setItem\([^)]+\)/g) ?? [];
    expect(storageMatches.length).toBeGreaterThan(0);
    for (const call of storageMatches) {
      expect(call).not.toMatch(/email|password|phone|secret|cookie|messages/i);
    }
    expect(res.body).toContain("&#39;");

    const dashHtml = renderDashboardHtml({
      id: "u-1",
      email: "agent@p48.local",
      name: "Agent Test",
      role: "agent",
    });
    expect(dashHtml).toContain("&#39;");

    await app.close();
  });

  it("rate limits public /api/widget/* routes per client IP", async () => {
    const app = await buildApp({
      config: createTestConfig({ WIDGET_RATE_LIMIT_MAX: "3" }),
      pool,
    });

    const headers = {
      origin: "https://app-camin-rehearsal.vercel.app",
      "x-forwarded-for": "198.51.100.44",
    };

    for (let i = 0; i < 3; i++) {
      const ok = await app.inject({
        method: "GET",
        url: "/api/widget/bootstrap?workspaceKey=camin-pilot",
        headers,
      });
      expect(ok.statusCode).toBe(200);
    }

    const blocked = await app.inject({
      method: "GET",
      url: "/api/widget/bootstrap?workspaceKey=camin-pilot",
      headers,
    });
    expect(blocked.statusCode).toBe(429);

    await app.close();
  });

  it("sanitizes XSS payloads on widget and dashboard messages and rejects empty-after-sanitization payloads", async () => {
    const app = await buildApp({ config: createTestConfig(), pool });
    const origin = "https://app-camin-rehearsal.vercel.app";

    // Pure XSS payload should be stripped to empty and rejected with 400
    const pureXssRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        initialMessage: "<script>alert('xss')</script>",
        clientMsgId: "xss-only-1",
      },
    });
    expect(pureXssRes.statusCode).toBe(400);

    // Mixed text + HTML/XSS tags should strip dangerous tags and preserve safe text
    const createRes = await app.inject({
      method: "POST",
      url: "/api/widget/conversations",
      headers: { origin },
      payload: {
        workspaceKey: "camin-pilot",
        initialMessage: "Salut <script>alert(1)</script> camera 12 <img src=x onerror=alert(2)>",
        clientMsgId: "xss-mixed-1",
        autoRoute: false,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.messages[0].body).not.toContain("<script");
    expect(created.messages[0].body).not.toContain("onerror=");
    expect(created.messages[0].body).not.toContain("<img");
    expect(created.messages[0].body).toContain("Salut");
    expect(created.messages[0].body).toContain("camera 12");

    // Subsequent widget message sanitization
    const visitorMsgRes = await app.inject({
      method: "POST",
      url: `/api/widget/conversations/${created.conversation.id}/messages`,
      headers: {
        origin,
        "x-workspace-key": "camin-pilot",
        "x-visitor-token": created.visitorToken,
      },
      payload: {
        body: "Mesaj <svg onload=alert(1)> curat",
        clientMsgId: "xss-mixed-2",
      },
    });
    expect(visitorMsgRes.statusCode).toBe(201);
    expect(visitorMsgRes.json().message.body).toBe("Mesaj  curat".replace(/\s+/g, " ").trim());

    // Dashboard agent message sanitization
    const agentCookie = await loginAsAgent(app);
    const agentMsgRes = await app.inject({
      method: "POST",
      url: `/api/conversations/${created.conversation.id}/messages`,
      headers: { cookie: agentCookie },
      payload: {
        body: "Răspuns <iframe src='javascript:alert(1)'></iframe> verificat",
        clientMsgId: "xss-agent-1",
      },
    });
    expect(agentMsgRes.statusCode).toBe(201);
    expect(agentMsgRes.json().message.body).not.toContain("<iframe");
    expect(agentMsgRes.json().message.body).toContain("Răspuns");
    expect(agentMsgRes.json().message.body).toContain("verificat");

    await app.close();
  });
});
