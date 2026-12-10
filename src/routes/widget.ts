import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { AppConfig } from "../config.js";
import { applyWidgetCorsHeaders, isOriginAllowed } from "../chat/origins.js";
import type { RealtimeHub } from "../chat/realtime.js";
import { sanitizeText } from "../chat/sanitize.js";
import {
  addMessage,
  countOnlineAgents,
  createOfflineTicket,
  createOrResumeVisitorConversation,
  getConversationForVisitor,
  getWorkspaceByPublicKey,
  listCannedResponses,
  listMessages,
  listVisitorHistory,
  type WorkspaceRecord,
} from "../chat/service.js";
import { sendNotificationEmail, validateEmailAddress } from "../notifications/email.js";
import { renderWidgetScript } from "../ui/widget-bundle.js";

function extractWorkspaceKey(request: FastifyRequest): string {
  const query = request.query as Record<string, unknown> | undefined;
  const body = request.body as Record<string, unknown> | undefined;
  const headerKey = request.headers["x-workspace-key"];

  if (typeof query?.workspaceKey === "string" && query.workspaceKey.trim()) {
    return query.workspaceKey.trim();
  }
  if (typeof headerKey === "string" && headerKey.trim()) {
    return headerKey.trim();
  }
  if (typeof body?.workspaceKey === "string" && body.workspaceKey.trim()) {
    return body.workspaceKey.trim();
  }
  return "";
}

function extractVisitorToken(request: FastifyRequest): string {
  const headerToken = request.headers["x-visitor-token"];
  if (typeof headerToken === "string" && headerToken.trim()) {
    return headerToken.trim();
  }
  const query = request.query as Record<string, unknown> | undefined;
  if (typeof query?.visitorToken === "string" && query.visitorToken.trim()) {
    return query.visitorToken.trim();
  }
  const body = request.body as Record<string, unknown> | undefined;
  if (typeof body?.visitorToken === "string" && body.visitorToken.trim()) {
    return body.visitorToken.trim();
  }
  return "";
}

async function resolveAndAuthorizeWidget(
  request: FastifyRequest,
  reply: FastifyReply,
  pool: Pool
): Promise<WorkspaceRecord | null> {
  const workspaceKey = extractWorkspaceKey(request);
  if (!workspaceKey) {
    await reply.code(400).send({ error: "workspaceKey is required" });
    return null;
  }

  const workspace = await getWorkspaceByPublicKey(pool, workspaceKey);
  if (!workspace) {
    await reply.code(404).send({ error: "Workspace not found" });
    return null;
  }

  const origin = request.headers.origin;
  if (origin !== undefined) {
    if (!isOriginAllowed(origin, workspace.allowedOrigins)) {
      await reply.code(403).send({ error: "Origin not allowed" });
      return null;
    }
    applyWidgetCorsHeaders(reply, origin);
  }

  return workspace;
}

export function registerWidgetRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; pool: Pool; realtime: RealtimeHub }
): void {
  const { config, pool, realtime } = deps;
  const widgetScript = renderWidgetScript();

  app.get("/widget.js", async (_request, reply) => {
    reply.header("Cross-Origin-Resource-Policy", "cross-origin");
    reply.header("Cache-Control", "public, max-age=300");
    return reply.code(200).type("application/javascript; charset=utf-8").send(widgetScript);
  });

  app.options("/api/widget/*", async (request, reply) => {
    const workspace = await resolveAndAuthorizeWidget(request, reply, pool);
    if (!workspace) {
      return;
    }
    return reply.code(204).send();
  });

  const widgetRateLimit = {
    rateLimit: {
      max: config.widgetRateLimitMax,
      timeWindow: "1 minute",
    },
  };

  app.get(
    "/api/widget/bootstrap",
    { config: widgetRateLimit },
    async (request, reply) => {
      const workspace = await resolveAndAuthorizeWidget(request, reply, pool);
      if (!workspace) {
        return;
      }
      const [cannedResponses, onlineAgentsCount] = await Promise.all([
        listCannedResponses(pool, workspace.id),
        countOnlineAgents(pool, workspace.id),
      ]);
      return reply.code(200).send({
        workspace: {
          name: workspace.name,
          publicKey: workspace.publicKey,
        },
        cannedResponses,
        isOffline: onlineAgentsCount === 0,
      });
    }
  );

  app.post<{
    Body: {
      visitorToken?: unknown;
      visitorName?: unknown;
      category?: unknown;
      pageUrl?: unknown;
      initialMessage?: unknown;
      clientMsgId?: unknown;
      forceNew?: unknown;
      autoRoute?: unknown;
    };
  }>("/api/widget/conversations", { config: widgetRateLimit }, async (request, reply) => {
    const workspace = await resolveAndAuthorizeWidget(request, reply, pool);
    if (!workspace) {
      return;
    }

    const body = request.body ?? {};
    const visitorToken =
      typeof body.visitorToken === "string" ? body.visitorToken.trim() : extractVisitorToken(request);
    const visitorName = typeof body.visitorName === "string" ? sanitizeText(body.visitorName) : undefined;
    const category = typeof body.category === "string" ? sanitizeText(body.category) : undefined;
    const pageUrl = typeof body.pageUrl === "string" ? sanitizeText(body.pageUrl) : undefined;
    const hasInitialMessage = typeof body.initialMessage === "string" && body.initialMessage.trim().length > 0;
    const initialMessage =
      typeof body.initialMessage === "string" ? sanitizeText(body.initialMessage) : undefined;
    const clientMsgId =
      typeof body.clientMsgId === "string" ? body.clientMsgId.trim() : undefined;
    const forceNew = body.forceNew === true;
    const autoRoute = body.autoRoute !== false;

    if (hasInitialMessage && (!initialMessage || initialMessage.length > 4000)) {
      return reply.code(400).send({ error: "Message body must be between 1 and 4000 characters" });
    }

    const result = await createOrResumeVisitorConversation(pool, config.sessionSecret, {
      workspaceId: workspace.id,
      visitorToken: visitorToken || undefined,
      visitorName: visitorName || undefined,
      category,
      pageUrl,
      initialMessage,
      clientMsgId,
      forceNew,
      autoRoute,
    });

    if (result.created) {
      realtime.broadcastConversationCreated(workspace.id, result.conversation);
      const firstMsg = result.messages[0];
      if (firstMsg) {
        realtime.broadcastMessage(workspace.id, result.conversation, firstMsg);
      }
    }

    return reply.code(result.created ? 201 : 200).send({
      visitorToken: result.visitorToken,
      conversation: result.conversation,
      messages: result.messages,
      created: result.created,
      routing: result.routing,
    });
  });

  app.post<{
    Body: {
      visitorToken?: unknown;
      visitorName?: unknown;
      email?: unknown;
      category?: unknown;
      pageUrl?: unknown;
      message?: unknown;
      clientMsgId?: unknown;
    };
  }>("/api/widget/offline-tickets", { config: widgetRateLimit }, async (request, reply) => {
    const workspace = await resolveAndAuthorizeWidget(request, reply, pool);
    if (!workspace) {
      return;
    }

    const body = request.body ?? {};
    const validEmail = validateEmailAddress(body.email);
    if (!validEmail) {
      return reply.code(400).send({ error: "Valid email address is required" });
    }

    const messageText = typeof body.message === "string" ? sanitizeText(body.message) : "";
    if (!messageText || messageText.length > 4000) {
      return reply.code(400).send({ error: "Message body must be between 1 and 4000 characters" });
    }

    const visitorToken =
      typeof body.visitorToken === "string" ? body.visitorToken.trim() : extractVisitorToken(request);
    const visitorName = typeof body.visitorName === "string" ? sanitizeText(body.visitorName) : undefined;
    const category = typeof body.category === "string" ? sanitizeText(body.category) : undefined;
    const pageUrl = typeof body.pageUrl === "string" ? sanitizeText(body.pageUrl) : undefined;
    const clientMsgId = typeof body.clientMsgId === "string" ? body.clientMsgId.trim() : undefined;

    const created = await createOfflineTicket(pool, config.sessionSecret, {
      workspaceId: workspace.id,
      visitorToken: visitorToken || undefined,
      visitorName: visitorName || undefined,
      visitorEmail: validEmail,
      category,
      pageUrl,
      message: messageText,
      clientMsgId,
    });

    const emailDelivery = await sendNotificationEmail(
      pool,
      {
        conversationId: created.conversation.id,
        recipientEmail: validEmail,
        subject: `Confirmare tichet suport — ${workspace.name}`,
        bodyText: `Bună,\n\nAm înregistrat tichetul tău de suport (${created.conversation.id.slice(0, 8)}):\n"${messageText}"\n\nÎți vom răspunde pe această adresă de email.`,
        kind: "ticket_confirmation",
      },
      config.smtp
    );

    realtime.broadcastConversationCreated(workspace.id, created.conversation);
    realtime.broadcastMessage(workspace.id, created.conversation, created.message);

    return reply.code(201).send({
      visitorToken: created.visitorToken,
      conversation: created.conversation,
      message: created.message,
      emailDelivery: {
        deliveryMode: emailDelivery.deliveryMode,
        status: emailDelivery.status,
      },
    });
  });

  app.get("/api/widget/history", { config: widgetRateLimit }, async (request, reply) => {
    const workspace = await resolveAndAuthorizeWidget(request, reply, pool);
    if (!workspace) {
      return;
    }

    const visitorToken = extractVisitorToken(request);
    if (!visitorToken) {
      return reply.code(401).send({ error: "Visitor token required" });
    }

    const conversations = await listVisitorHistory(
      pool,
      config.sessionSecret,
      workspace.id,
      visitorToken
    );
    return reply.code(200).send({ conversations });
  });

  app.get<{
    Params: { id: string };
    Querystring: { afterSeq?: string };
  }>("/api/widget/conversations/:id/messages", { config: widgetRateLimit }, async (request, reply) => {
    const workspace = await resolveAndAuthorizeWidget(request, reply, pool);
    if (!workspace) {
      return;
    }

    const visitorToken = extractVisitorToken(request);
    if (!visitorToken) {
      return reply.code(401).send({ error: "Visitor token required" });
    }

    const conversation = await getConversationForVisitor(
      pool,
      config.sessionSecret,
      request.params.id,
      workspace.id,
      visitorToken
    );
    if (!conversation) {
      return reply.code(404).send({ error: "Conversation not found" });
    }

    const rawAfter = Number(request.query.afterSeq ?? 0);
    const afterSeq = Number.isFinite(rawAfter) && rawAfter > 0 ? Math.floor(rawAfter) : 0;
    const messages = await listMessages(pool, conversation.id, afterSeq, {
      includeInternal: false,
    });

    return reply.code(200).send({ conversation, messages });
  });

  app.post<{
    Params: { id: string };
    Body: { body?: unknown; clientMsgId?: unknown; visitorToken?: unknown };
  }>("/api/widget/conversations/:id/messages", { config: widgetRateLimit }, async (request, reply) => {
    const workspace = await resolveAndAuthorizeWidget(request, reply, pool);
    if (!workspace) {
      return;
    }

    const visitorToken = extractVisitorToken(request);
    if (!visitorToken) {
      return reply.code(401).send({ error: "Visitor token required" });
    }

    const conversation = await getConversationForVisitor(
      pool,
      config.sessionSecret,
      request.params.id,
      workspace.id,
      visitorToken
    );
    if (!conversation) {
      return reply.code(404).send({ error: "Conversation not found" });
    }

    const text = typeof request.body?.body === "string" ? sanitizeText(request.body.body) : "";
    if (!text || text.length > 4000) {
      return reply.code(400).send({ error: "Message body must be between 1 and 4000 characters" });
    }

    const clientMsgId =
      typeof request.body?.clientMsgId === "string" && request.body.clientMsgId.trim()
        ? request.body.clientMsgId.trim()
        : randomUUID();

    const result = await addMessage(pool, {
      conversationId: conversation.id,
      senderType: "visitor",
      senderName: conversation.visitorLabel,
      body: text,
      clientMsgId,
    });

    if (!result.deduplicated) {
      realtime.broadcastMessage(workspace.id, result.conversation, result.message);
      realtime.broadcastConversationUpdated(workspace.id, result.conversation);
    }

    return reply.code(result.deduplicated ? 200 : 201).send({
      message: result.message,
      conversation: result.conversation,
      deduplicated: result.deduplicated,
    });
  });
}
