import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { getSessionUser, SESSION_COOKIE_NAME, type AuthUser } from "../auth/session.js";
import type { AppConfig } from "../config.js";
import type { RealtimeHub } from "../chat/realtime.js";
import { recordAgentHeartbeat } from "../chat/presence-monitor.js";
import { sanitizeText } from "../chat/sanitize.js";
import { sendNotificationEmail } from "../notifications/email.js";
import {
  addMessage,
  claimConversation,
  getConversationForAgent,
  getDefaultWorkspaceForAgent,
  listCannedResponses,
  listConversations,
  listMessages,
  listVisitorHistoryForAgent,
  listWorkspaceAgents,
  markConversationRead,
  normalizePresenceStatus,
  normalizePriority,
  normalizeStatus,
  transferConversation,
  updateAgentPresence,
  updateConversation,
  upsertCannedResponse,
  type WorkspaceRecord,
} from "../chat/service.js";

async function requireAgentContext(
  request: FastifyRequest,
  reply: FastifyReply,
  pool: Pool,
  config: AppConfig
): Promise<{ user: AuthUser; workspace: WorkspaceRecord } | null> {
  const rawToken = request.cookies[SESSION_COOKIE_NAME] ?? "";
  const user = await getSessionUser(pool, rawToken, config.sessionSecret);
  if (!user) {
    await reply.code(401).send({ error: "Unauthorized" });
    return null;
  }
  if (user.role === "vizitator") {
    await reply.code(403).send({ error: "Forbidden" });
    return null;
  }
  const workspace = await getDefaultWorkspaceForAgent(pool, user.id);
  if (!workspace) {
    await reply.code(404).send({ error: "Workspace not found" });
    return null;
  }
  return { user, workspace };
}

export function registerConversationRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; pool: Pool; realtime: RealtimeHub }
): void {
  const { config, pool, realtime } = deps;

  app.get<{
    Querystring: { status?: string; priority?: string };
  }>("/api/conversations", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }

    const rawStatus = request.query.status?.trim();
    const rawPriority = request.query.priority?.trim();

    const status =
      rawStatus && rawStatus !== "all" ? normalizeStatus(rawStatus) : undefined;
    if (rawStatus && rawStatus !== "all" && !status) {
      return reply.code(400).send({ error: "Invalid status filter" });
    }

    const priority =
      rawPriority && rawPriority !== "all" ? normalizePriority(rawPriority) : undefined;
    if (rawPriority && rawPriority !== "all" && !priority) {
      return reply.code(400).send({ error: "Invalid priority filter" });
    }

    const conversations = await listConversations(pool, ctx.workspace.id, {
      status: status ?? undefined,
      priority: priority ?? undefined,
    });

    return reply.code(200).send({
      workspace: {
        id: ctx.workspace.id,
        name: ctx.workspace.name,
        publicKey: ctx.workspace.publicKey,
      },
      conversations,
    });
  });

  app.get<{
    Params: { id: string };
    Querystring: { afterSeq?: string; markRead?: string };
  }>("/api/conversations/:id", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }

    let conversation = await getConversationForAgent(pool, request.params.id, ctx.workspace.id);
    if (!conversation) {
      return reply.code(404).send({ error: "Conversation not found" });
    }

    const shouldMarkRead = request.query.markRead !== "false";
    if (shouldMarkRead && conversation.unreadAgentCount > 0) {
      const updated = await markConversationRead(pool, conversation.id, ctx.workspace.id);
      if (updated) {
        conversation = updated;
        realtime.broadcastConversationUpdated(ctx.workspace.id, updated);
      }
    }

    const rawAfter = Number(request.query.afterSeq ?? 0);
    const afterSeq = Number.isFinite(rawAfter) && rawAfter > 0 ? Math.floor(rawAfter) : 0;
    const messages = await listMessages(pool, conversation.id, afterSeq, {
      includeInternal: true,
    });
    const visitorHistory = await listVisitorHistoryForAgent(pool, conversation.id, ctx.workspace.id);

    return reply.code(200).send({ conversation, messages, visitorHistory });
  });

  app.post<{
    Params: { id: string };
    Body: { body?: unknown; clientMsgId?: unknown; isInternalNote?: unknown };
  }>("/api/conversations/:id/messages", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }

    const existing = await getConversationForAgent(pool, request.params.id, ctx.workspace.id);
    if (!existing) {
      return reply.code(404).send({ error: "Conversation not found" });
    }

    const isInternalNote = request.body?.isInternalNote === true;
    if (!isInternalNote && existing.assignedAgentId && existing.assignedAgentId !== ctx.user.id) {
      return reply.code(409).send({
        error: `Conversația este preluată de ${existing.assignedAgentName ?? "alt agent"}. Solicită transferul.`,
      });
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
      conversationId: existing.id,
      senderType: isInternalNote ? "internal_note" : "agent",
      senderUserId: ctx.user.id,
      senderName: ctx.user.name,
      body: text,
      clientMsgId,
    });

    if (!result.deduplicated) {
      realtime.broadcastMessage(ctx.workspace.id, result.conversation, result.message);
      realtime.broadcastConversationUpdated(ctx.workspace.id, result.conversation);
    }

    let emailNotification: { deliveryMode: string; status: string } | null = null;
    if (
      !result.deduplicated &&
      !isInternalNote &&
      existing.status === "offline_ticket" &&
      existing.visitorEmail
    ) {
      const sent = await sendNotificationEmail(
        pool,
        {
          conversationId: existing.id,
          recipientEmail: existing.visitorEmail,
          subject: `Răspuns nou la tichetul tău de suport — ${ctx.workspace.name}`,
          bodyText: `${ctx.user.name} a răspuns la tichetul tău:\n\n${text}`,
          kind: "agent_reply",
        },
        config.smtp
      );
      emailNotification = {
        deliveryMode: sent.deliveryMode,
        status: sent.status,
      };
    }

    return reply.code(result.deduplicated ? 200 : 201).send({
      message: result.message,
      conversation: result.conversation,
      deduplicated: result.deduplicated,
      emailNotification,
    });
  });

  app.patch<{
    Params: { id: string };
    Body: { priority?: unknown; status?: unknown; assignToMe?: unknown; markRead?: unknown };
  }>("/api/conversations/:id", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }

    const body = request.body ?? {};
    const patch: {
      priority?: "urgentă" | "normală" | "scăzută";
      status?: "open" | "offline_ticket" | "resolved";
      assignedAgentId?: string | null;
      markRead?: boolean;
    } = {};

    if (body.priority !== undefined) {
      const p = normalizePriority(body.priority);
      if (!p) {
        return reply.code(400).send({ error: "Invalid priority" });
      }
      patch.priority = p;
    }

    if (body.status !== undefined) {
      const s = normalizeStatus(body.status);
      if (!s) {
        return reply.code(400).send({ error: "Invalid status" });
      }
      patch.status = s;
    }

    if (body.assignToMe === true) {
      patch.assignedAgentId = ctx.user.id;
    }

    if (body.markRead === true) {
      patch.markRead = true;
    }

    const updated = await updateConversation(pool, request.params.id, ctx.workspace.id, patch);
    if (!updated) {
      return reply.code(404).send({ error: "Conversation not found" });
    }

    realtime.broadcastConversationUpdated(ctx.workspace.id, updated);
    return reply.code(200).send({ conversation: updated });
  });

  app.post<{
    Params: { id: string };
  }>("/api/conversations/:id/claim", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }

    const result = await claimConversation(pool, {
      conversationId: request.params.id,
      workspaceId: ctx.workspace.id,
      agentId: ctx.user.id,
      agentName: ctx.user.name,
    });

    if (!result.ok) {
      return reply.code(result.code).send({ error: result.error });
    }

    realtime.broadcastConversationUpdated(ctx.workspace.id, result.conversation);
    return reply.code(200).send({ conversation: result.conversation });
  });

  app.post<{
    Params: { id: string };
    Body: { targetAgentId?: unknown; category?: unknown };
  }>("/api/conversations/:id/transfer", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }

    const b = request.body ?? {};
    const targetAgentId =
      b.targetAgentId === null
        ? null
        : typeof b.targetAgentId === "string" && b.targetAgentId.trim()
          ? b.targetAgentId.trim()
          : undefined;
    const category =
      typeof b.category === "string" ? b.category.trim() : undefined;

    if (targetAgentId === undefined && category === undefined) {
      return reply.code(400).send({ error: "targetAgentId or category is required" });
    }

    const result = await transferConversation(pool, {
      conversationId: request.params.id,
      workspaceId: ctx.workspace.id,
      fromAgentName: ctx.user.name,
      targetAgentId,
      category,
    });

    if (!result.ok) {
      return reply.code(result.code).send({ error: result.error });
    }

    realtime.broadcastMessage(ctx.workspace.id, result.conversation, result.systemMessage);
    realtime.broadcastConversationUpdated(ctx.workspace.id, result.conversation);
    return reply.code(200).send({
      conversation: result.conversation,
      systemMessage: result.systemMessage,
    });
  });

  app.get("/api/agents", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }
    const agents = await listWorkspaceAgents(pool, ctx.workspace.id);
    return reply.code(200).send({ agents });
  });

  app.patch<{
    Body: { presenceStatus?: unknown; maxConcurrentChats?: unknown };
  }>("/api/agents/me/presence", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }

    const presenceStatus = normalizePresenceStatus(request.body?.presenceStatus);
    if (!presenceStatus) {
      return reply.code(400).send({ error: "Invalid presenceStatus" });
    }

    let maxConcurrentChats: number | undefined;
    if (request.body?.maxConcurrentChats !== undefined) {
      const rawMax = Number(request.body.maxConcurrentChats);
      if (!Number.isInteger(rawMax) || rawMax < 1 || rawMax > 50) {
        return reply.code(400).send({ error: "maxConcurrentChats must be an integer between 1 and 50" });
      }
      maxConcurrentChats = rawMax;
    }

    const agent = await updateAgentPresence(pool, ctx.workspace.id, ctx.user.id, {
      presenceStatus,
      maxConcurrentChats,
    });
    if (!agent) {
      return reply.code(404).send({ error: "Agent membership not found" });
    }

    realtime.broadcastPresenceUpdated(ctx.workspace.id, agent);
    return reply.code(200).send({ agent });
  });

  app.post("/api/agents/me/heartbeat", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }

    const recorded = await recordAgentHeartbeat(pool, ctx.workspace.id, ctx.user.id);
    if (!recorded) {
      return reply.code(404).send({ error: "Agent membership not found" });
    }

    return reply.code(200).send({
      ok: true,
      lastHeartbeatAt: recorded.lastHeartbeatAt,
    });
  });

  app.get("/api/canned-responses", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }
    const cannedResponses = await listCannedResponses(pool, ctx.workspace.id);
    return reply.code(200).send({ cannedResponses });
  });

  app.post<{
    Body: {
      slug?: unknown;
      category?: unknown;
      title?: unknown;
      shortcut?: unknown;
      body?: unknown;
      quickPrompt?: unknown;
      sortOrder?: unknown;
    };
  }>("/api/canned-responses", async (request, reply) => {
    const ctx = await requireAgentContext(request, reply, pool, config);
    if (!ctx) {
      return;
    }

    const b = request.body ?? {};
    const slug = typeof b.slug === "string" ? b.slug.trim() : "";
    const category = typeof b.category === "string" ? b.category.trim() : "";
    const title = typeof b.title === "string" ? b.title.trim() : "";
    const shortcut = typeof b.shortcut === "string" ? b.shortcut.trim() : "";
    const text = typeof b.body === "string" ? b.body.trim() : "";
    const quickPrompt = typeof b.quickPrompt === "string" ? b.quickPrompt.trim() : title;
    const sortOrder = typeof b.sortOrder === "number" && Number.isFinite(b.sortOrder) ? b.sortOrder : 100;

    if (!slug || !category || !title || !shortcut || !text) {
      return reply.code(400).send({ error: "Missing required fields" });
    }

    const item = await upsertCannedResponse(pool, ctx.workspace.id, {
      slug,
      category,
      title,
      shortcut,
      body: text,
      quickPrompt,
      sortOrder,
    });

    return reply.code(200).send({ cannedResponse: item });
  });
}
