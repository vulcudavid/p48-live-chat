import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createPool } from "../src/db/pool.js";

const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgrespassword@localhost:5432/p48_test";

describe("GET /health", () => {
  let pool: Pool;

  beforeAll(() => {
    pool = createPool(dbUrl);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("returns 200 with db=connected when PostgreSQL responds", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-secret-key-for-health-check-32chars",
    });
    const app = await buildApp({ config, pool });

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok", db: "connected" });
    await app.close();
  });

  it("returns 503 with db=disconnected when PostgreSQL query fails", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-secret-key-for-health-check-32chars",
    });
    const failingPool = {
      query: async () => {
        throw new Error("connection refused");
      },
    } as unknown as Pool;
    const app = await buildApp({ config, pool: failingPool });

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: "error", db: "disconnected" });
    await app.close();
  });
});
