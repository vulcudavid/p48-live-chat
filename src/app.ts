import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { RealtimeHub } from "./chat/realtime.js";
import type { AppConfig } from "./config.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerConversationRoutes } from "./routes/conversations.js";
import { registerDashboardRoutes } from "./routes/dashboard.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerWidgetRoutes } from "./routes/widget.js";

export interface AppDependencies {
  config: AppConfig;
  pool: Pool;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.config.nodeEnv !== "test",
    trustProxy: true,
  });

  await app.register(cookie);
  await app.register(formbody);
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (request) => ({
      statusCode: 429,
      error: request.url.startsWith("/api/widget")
        ? "Too many widget requests"
        : "Too many login attempts",
    }),
  });

  const realtime = new RealtimeHub({ config: deps.config, pool: deps.pool });
  realtime.attach(app);

  registerHealthRoutes(app, deps.pool);
  registerAuthRoutes(app, { config: deps.config, pool: deps.pool });
  registerWidgetRoutes(app, { config: deps.config, pool: deps.pool, realtime });
  registerConversationRoutes(app, { config: deps.config, pool: deps.pool, realtime });
  registerDashboardRoutes(app, { config: deps.config, pool: deps.pool });

  return app;
}
