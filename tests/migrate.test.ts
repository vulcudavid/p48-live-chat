import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { createPool } from "../src/db/pool.js";
import { runMigrations } from "../src/db/migrate.js";

const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgrespassword@localhost:5432/p48_test";

describe("runMigrations", () => {
  let pool: Pool;

  beforeAll(() => {
    pool = createPool(dbUrl);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("applies 001_init.sql idempotently and enforces role CHECK constraint", async () => {
    await runMigrations(pool);
    const secondRun = await runMigrations(pool);
    expect(secondRun).toEqual([]);

    const { rows } = await pool.query<{ filename: string }>(
      "SELECT filename FROM schema_migrations WHERE filename = '001_init.sql'"
    );
    expect(rows).toHaveLength(1);

    await expect(
      pool.query(
        "INSERT INTO users (email, name, role, password_hash) VALUES ('bad@p48.local', 'Bad', 'invalid_role', 'x')"
      )
    ).rejects.toThrow();
  });
});
