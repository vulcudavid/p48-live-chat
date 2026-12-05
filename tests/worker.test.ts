import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { loadConfig } from "../src/config.js";
import { createPool } from "../src/db/pool.js";
import { runMigrations } from "../src/db/migrate.js";
import { seedUsers } from "../src/db/seed.js";
import { runWorkerTick, startWorker } from "../src/worker.js";

const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgrespassword@localhost:5432/p48_test";

describe("background worker", () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
    await seedUsers(pool, {
      SEED_ADMIN_PASSWORD: "AdminPassword!123",
      SEED_SUPERVISOR_PASSWORD: "SupervisorPassword!123",
      SEED_AGENT_PASSWORD: "AgentPassword!123",
      SEED_VISITOR_PASSWORD: "VisitorPassword!123",
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("prunes expired sessions while keeping active sessions intact", async () => {
    const { rows: users } = await pool.query<{ id: string }>(
      "SELECT id FROM users WHERE email = 'admin@p48.local' LIMIT 1"
    );
    const userId = users[0]!.id;

    await pool.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES
         ($1, 'expired_token_hash_test', NOW() - INTERVAL '1 hour'),
         ($1, 'active_token_hash_test', NOW() + INTERVAL '1 hour')
       ON CONFLICT (token_hash) DO NOTHING`,
      [userId]
    );

    const result = await runWorkerTick(pool);
    expect(result.prunedSessions).toBeGreaterThanOrEqual(1);

    const { rows: remaining } = await pool.query<{ token_hash: string }>(
      "SELECT token_hash FROM sessions WHERE token_hash IN ('expired_token_hash_test', 'active_token_hash_test')"
    );
    expect(remaining.map((r) => r.token_hash)).toEqual(["active_token_hash_test"]);

    await pool.query("DELETE FROM sessions WHERE token_hash = 'active_token_hash_test'");
  });

  it("starts and stops cleanly", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl,
      SESSION_SECRET: "test-session-secret-minimum-32-chars",
      WORKER_INTERVAL_MS: "60000",
    });
    const worker = await startWorker({ config, pool });
    await worker.stop();
  });
});
