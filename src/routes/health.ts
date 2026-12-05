import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

export function registerHealthRoutes(app: FastifyInstance, pool: Pool): void {
  app.get("/health", async (_request, reply) => {
    const timestamp = new Date().toISOString();
    try {
      await pool.query("SELECT 1");
      return reply.code(200).send({
        status: "ok",
        db: "connected",
        timestamp,
      });
    } catch (err) {
      app.log.error({ err }, "Healthcheck database query failed");
      return reply.code(503).send({
        status: "error",
        db: "disconnected",
        timestamp,
      });
    }
  });
}
