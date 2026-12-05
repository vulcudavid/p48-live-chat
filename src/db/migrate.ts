import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Pool } from "pg";
import { loadConfig } from "../config.js";
import { createPool } from "./pool.js";

const MIGRATION_LOCK_KEY = 480001;

export async function runMigrations(
  pool: Pool,
  migrationsDir: string = path.resolve(process.cwd(), "migrations")
): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];

  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const entries = await fs.readdir(migrationsDir);
    const sqlFiles = entries.filter((f) => f.endsWith(".sql")).sort();

    const existing = await client.query<{ filename: string }>("SELECT filename FROM schema_migrations");
    const appliedSet = new Set(existing.rows.map((r) => r.filename));

    for (const filename of sqlFiles) {
      if (appliedSet.has(filename)) {
        continue;
      }
      const sql = await fs.readFile(path.join(migrationsDir, filename), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [filename]);
        await client.query("COMMIT");
        applied.push(filename);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  try {
    const applied = await runMigrations(pool);
    console.log(`Migrations complete. Applied: ${applied.length > 0 ? applied.join(", ") : "none"}`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
}
