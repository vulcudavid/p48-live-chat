import { pathToFileURL } from "node:url";
import type { Pool } from "pg";
import { loadConfig, type AppConfig } from "./config.js";
import { createPool } from "./db/pool.js";

export async function runWorkerTick(pool: Pool): Promise<{ prunedSessions: number }> {
  const result = await pool.query("DELETE FROM sessions WHERE expires_at <= NOW()");
  return { prunedSessions: result.rowCount ?? 0 };
}

export async function startWorker(deps: {
  config: AppConfig;
  pool: Pool;
}): Promise<{ stop: () => Promise<void> }> {
  await runWorkerTick(deps.pool);

  let running = false;
  const timer = setInterval(() => {
    if (running) {
      return;
    }
    running = true;
    runWorkerTick(deps.pool)
      .catch((err: unknown) => {
        console.error("Worker tick error:", err);
      })
      .finally(() => {
        running = false;
      });
  }, deps.config.workerIntervalMs);

  return {
    stop: async () => {
      clearInterval(timer);
    },
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  const worker = await startWorker({ config, pool });

  console.log(`P48 worker started (interval: ${config.workerIntervalMs}ms)`);

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`Shutting down worker (${signal})`);
    await worker.stop();
    await pool.end();
    process.exit(0);
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error("Fatal worker startup error:", err);
    process.exit(1);
  });
}
