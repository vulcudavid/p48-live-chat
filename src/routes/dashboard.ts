import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { getSessionUser, SESSION_COOKIE_NAME } from "../auth/session.js";
import type { AppConfig } from "../config.js";
import { renderDashboardHtml } from "../ui/dashboard-html.js";

export function registerDashboardRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; pool: Pool }
): void {
  const { config, pool } = deps;

  const handler = async (request: FastifyRequest, reply: FastifyReply) => {
    const rawToken = request.cookies[SESSION_COOKIE_NAME] ?? "";
    const user = await getSessionUser(pool, rawToken, config.sessionSecret);
    if (!user || user.role === "vizitator") {
      return reply.redirect("/login", 302);
    }
    return reply.code(200).type("text/html; charset=utf-8").send(renderDashboardHtml(user));
  };

  app.get("/", handler);
  app.get("/dashboard", handler);
}
