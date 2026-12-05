import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createPool } from "../src/db/pool.js";
import { runMigrations } from "../src/db/migrate.js";
import { seedUsers } from "../src/db/seed.js";

const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgrespassword@localhost:5432/p48_test";

const seedEnv: NodeJS.ProcessEnv = {
  SEED_ADMIN_PASSWORD: "AdminPassword!123",
  SEED_SUPERVISOR_PASSWORD: "SupervisorPassword!123",
  SEED_AGENT_PASSWORD: "AgentPassword!123",
  SEED_VISITOR_PASSWORD: "VisitorPassword!123",
};

describe("auth routes and sessions", () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
    await seedUsers(pool, seedEnv);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("serves HTML login page on GET /login", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-session-secret-minimum-32-chars",
    });
    const app = await buildApp({ config, pool });

    const res = await app.inject({ method: "GET", url: "/login" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain("<form");
    expect(res.body).toContain('name="email"');
    expect(res.body).toContain('name="password"');
    await app.close();
  });

  it("returns 401 on GET /api/me without a session cookie", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-session-secret-minimum-32-chars",
    });
    const app = await buildApp({ config, pool });

    const res = await app.inject({ method: "GET", url: "/api/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Unauthorized" });
    await app.close();
  });

  it("returns 400 for malformed login input and 401 for invalid credentials", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-session-secret-minimum-32-chars",
    });
    const app = await buildApp({ config, pool });

    const badInput = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "", password: "" },
    });
    expect(badInput.statusCode).toBe(400);

    const badCreds = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "admin@p48.local", password: "wrong-password" },
    });
    expect(badCreds.statusCode).toBe(401);
    await app.close();
  });

  it("logs in all 4 roles, sets HttpOnly/SameSite=Lax cookie, protects /api/me, and supports logout", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-session-secret-minimum-32-chars",
    });
    const app = await buildApp({ config, pool });

    const accounts = [
      { email: "admin@p48.local", password: seedEnv.SEED_ADMIN_PASSWORD!, role: "admin" },
      { email: "supervizor@p48.local", password: seedEnv.SEED_SUPERVISOR_PASSWORD!, role: "supervizor" },
      { email: "agent@p48.local", password: seedEnv.SEED_AGENT_PASSWORD!, role: "agent" },
      { email: "vizitator@p48.local", password: seedEnv.SEED_VISITOR_PASSWORD!, role: "vizitator" },
    ];

    for (const acc of accounts) {
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: acc.email, password: acc.password },
      });
      expect(loginRes.statusCode).toBe(200);
      expect(loginRes.json()).toMatchObject({
        user: { email: acc.email, role: acc.role },
      });

      const setCookie = loginRes.headers["set-cookie"];
      const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
      expect(cookieHeader).toBeDefined();
      expect(cookieHeader).toContain("p48_session=");
      expect(cookieHeader).toContain("HttpOnly");
      expect(cookieHeader).toContain("SameSite=Lax");
      expect(cookieHeader).not.toContain("Secure");

      const cookiePair = cookieHeader!.split(";")[0]!;
      const meRes = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { cookie: cookiePair },
      });
      expect(meRes.statusCode).toBe(200);
      expect(meRes.json()).toMatchObject({
        user: { email: acc.email, role: acc.role },
      });

      const logoutRes = await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: { cookie: cookiePair },
      });
      expect(logoutRes.statusCode).toBe(200);

      const meAfterLogout = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { cookie: cookiePair },
      });
      expect(meAfterLogout.statusCode).toBe(401);
    }

    await app.close();
  });

  it("sets Secure attribute on session cookie when NODE_ENV=production", async () => {
    const config = loadConfig({
      NODE_ENV: "production",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "prod-session-secret-minimum-32-chars",
    });
    const app = await buildApp({ config, pool });

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "admin@p48.local", password: seedEnv.SEED_ADMIN_PASSWORD! },
    });
    expect(loginRes.statusCode).toBe(200);
    const setCookie = loginRes.headers["set-cookie"];
    const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(cookieHeader).toContain("Secure");
    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("SameSite=Lax");

    await app.close();
  });

  it("rate limits POST /api/auth/login per forwarded client IP (trustProxy)", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-session-secret-minimum-32-chars",
      LOGIN_RATE_LIMIT_MAX: "3",
    });
    const app = await buildApp({ config, pool });

    for (let i = 0; i < 3; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { "x-forwarded-for": "203.0.113.10" },
        payload: { email: "admin@p48.local", password: "wrong" },
      });
      expect(res.statusCode).toBe(401);
    }

    const blocked = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "x-forwarded-for": "203.0.113.10" },
      payload: { email: "admin@p48.local", password: "wrong" },
    });
    expect(blocked.statusCode).toBe(429);

    const otherIp = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "x-forwarded-for": "203.0.113.11" },
      payload: { email: "admin@p48.local", password: "wrong" },
    });
    expect(otherIp.statusCode).toBe(401);

    await app.close();
  });
});
