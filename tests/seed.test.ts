import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { createPool } from "../src/db/pool.js";
import { runMigrations } from "../src/db/migrate.js";
import { seedUsers } from "../src/db/seed.js";
import { verifyPassword } from "../src/auth/password.js";

const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgrespassword@localhost:5432/p48_test";

const seedEnv: NodeJS.ProcessEnv = {
  SEED_ADMIN_PASSWORD: "AdminPassword!123",
  SEED_SUPERVISOR_PASSWORD: "SupervisorPassword!123",
  SEED_AGENT_PASSWORD: "AgentPassword!123",
  SEED_VISITOR_PASSWORD: "VisitorPassword!123",
};

describe("seedUsers", () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("throws if any SEED_*_PASSWORD env var is missing", async () => {
    await expect(seedUsers(pool, { ...seedEnv, SEED_AGENT_PASSWORD: "" })).rejects.toThrow(
      /SEED_AGENT_PASSWORD/
    );
  });

  it("seeds all 4 roles idempotently with verifiable scrypt hashes", async () => {
    await seedUsers(pool, seedEnv);
    await seedUsers(pool, seedEnv);

    const { rows } = await pool.query<{ email: string; role: string; password_hash: string }>(
      "SELECT email, role, password_hash FROM users WHERE email LIKE '%@p48.local' ORDER BY role"
    );
    expect(rows.map((r) => r.role)).toEqual(["admin", "agent", "supervizor", "vizitator"]);
    const adminRow = rows.find((r) => r.role === "admin")!;
    expect(await verifyPassword(seedEnv.SEED_ADMIN_PASSWORD!, adminRow.password_hash)).toBe(true);
    expect(await verifyPassword("wrong-password", adminRow.password_hash)).toBe(false);
  });
});
