import { Pool } from "pg";

export function createPool(databaseUrl: string): Pool {
  const useSsl = process.env.DATABASE_SSL === "true";
  return new Pool({
    connectionString: databaseUrl,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
  });
}
