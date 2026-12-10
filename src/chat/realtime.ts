import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { WebSocket, WebSocketServer } from "ws";
import { getSessionUser, SESSION_COOKIE_NAME, type AuthUser } from "../auth/session.js";
import type { AppConfig } from "../config.js";
import { isOriginAllowed } from "./origins.js";
import { recordAgentHeartbeat } from "./presence-monitor.js";
import { sanitizeText } from "./sanitize.js";
import {
  addMessage,
  getConversationForAgent,
  getConversationForVisitor,
  getDefaultWorkspaceForAgent,
  getWorkspaceByPublicKey,
  listMessages,
  type AgentMemberRecord,
  type ConversationRecord,
  type MessageRecord,
} from "./service.js";

interface ClientMeta {
  role: "agent" | "visitor";
  workspaceId: string;
  conversationId?: string;
  user?: AuthUser;
  visitorLabel?: string;
}

interface WsEnvelope {
  type: string;
  payload?: Record<string, unknown>;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) {
    return result;
  }
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) {
      continue;
    }
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function rejectUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  socket.write(`HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

function sendJson(ws: WebSocket, type: string, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, payload }));
  }
}

export class RealtimeHub {
  private readonly pool: Pool;
  private readonly config: AppConfig;
  private readonly wss: WebSocketServer;
  private readonly agentSockets = new Map<string, Set<WebSocket>>();
  private readonly visitorSockets = new Map<string, Set<WebSocket>>();
  private readonly metaBySocket = new WeakMap<WebSocket, ClientMeta>();

  constructor(deps: { pool: Pool; config: AppConfig }) {
    this.pool = deps.pool;
    this.config = deps.config;
    this.wss = new WebSocketServer({ noServer: true });
  }

  attach(app: FastifyInstance): void {
    app.server.on("upgrade", (req, socket, head) => {
      void this.handleUpgrade(req, socket, head);
    });

    app.addHook("onClose", async () => {
      await this.close();
    });
  }

  private async handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }

    if (url.pathname !== "/ws") {
      return;
    }

    const role = url.searchParams.get("role");

    if (role === "agent") {
      const cookies = parseCookies(req.headers.cookie);
      const rawToken = cookies[SESSION_COOKIE_NAME] ?? "";
      const user = await getSessionUser(this.pool, rawToken, this.config.sessionSecret);
      if (!user || user.role === "vizitator") {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }

      const workspace = await getDefaultWorkspaceForAgent(this.pool, user.id);
      if (!workspace) {
        rejectUpgrade(socket, 404, "Workspace Not Found");
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.registerSocket(ws, {
          role: "agent",
          workspaceId: workspace.id,
          user,
        });
      });
      return;
    }

    if (role === "visitor") {
      const workspaceKey = (url.searchParams.get("workspaceKey") ?? "").trim();
      const visitorToken = (url.searchParams.get("visitorToken") ?? "").trim();
      const conversationId = (url.searchParams.get("conversationId") ?? "").trim();

      if (!workspaceKey || !visitorToken || !conversationId) {
        rejectUpgrade(socket, 400, "Missing parameters");
        return;
      }

      const workspace = await getWorkspaceByPublicKey(this.pool, workspaceKey);
      if (!workspace) {
        rejectUpgrade(socket, 404, "Workspace Not Found");
        return;
      }

      const origin = req.headers.origin;
      if (origin && !isOriginAllowed(origin, workspace.allowedOrigins)) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }

      const conversation = await getConversationForVisitor(
        this.pool,
        this.config.sessionSecret,
        conversationId,
        workspace.id,
        visitorToken
      );
      if (!conversation) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.registerSocket(ws, {
          role: "visitor",
          workspaceId: workspace.id,
          conversationId: conversation.id,
          visitorLabel: conversation.visitorLabel,
        });
      });
      return;
    }

    rejectUpgrade(socket, 400, "Invalid role");
  }

  private registerSocket(ws: WebSocket, meta: ClientMeta): void {
    this.metaBySocket.set(ws, meta);

    if (meta.role === "agent" && meta.user) {
      let set = this.agentSockets.get(meta.workspaceId);
      if (!set) {
        set = new Set();
        this.agentSockets.set(meta.workspaceId, set);
      }
      set.add(ws);
      void recordAgentHeartbeat(this.pool, meta.workspaceId, meta.user.id).catch(() => undefined);
      sendJson(ws, "connected", {
        role: "agent",
        workspaceId: meta.workspaceId,
        user: meta.user,
      });
    } else if (meta.conversationId) {
      let set = this.visitorSockets.get(meta.conversationId);
      if (!set) {
        set = new Set();
        this.visitorSockets.set(meta.conversationId, set);
      }
      set.add(ws);
      sendJson(ws, "connected", {
        role: "visitor",
        workspaceId: meta.workspaceId,
        conversationId: meta.conversationId,
      });
    }

    ws.on("message", (raw) => {
      void this.handleMessage(ws, raw.toString());
    });

    ws.on("close", () => {
      this.unregisterSocket(ws);
    });

    ws.on("error", () => {
      this.unregisterSocket(ws);
    });
  }

  private unregisterSocket(ws: WebSocket): void {
    const meta = this.metaBySocket.get(ws);
    if (!meta) {
      return;
    }
    if (meta.role === "agent") {
      const set = this.agentSockets.get(meta.workspaceId);
      set?.delete(ws);
      if (set && set.size === 0) {
        this.agentSockets.delete(meta.workspaceId);
      }
    } else if (meta.conversationId) {
      const set = this.visitorSockets.get(meta.conversationId);
      set?.delete(ws);
      if (set && set.size === 0) {
        this.visitorSockets.delete(meta.conversationId);
      }
    }
  }

  private async handleMessage(ws: WebSocket, rawText: string): Promise<void> {
    const meta = this.metaBySocket.get(ws);
    if (!meta) {
      return;
    }

    let frame: WsEnvelope;
    try {
      frame = JSON.parse(rawText) as WsEnvelope;
    } catch {
      sendJson(ws, "error", { message: "Invalid JSON frame" });
      return;
    }

    if (frame.type === "ping") {
      sendJson(ws, "pong", { ts: Date.now() });
      return;
    }

    const payload = frame.payload ?? {};

    if (frame.type === "agent:heartbeat" && meta.role === "agent" && meta.user) {
      const recorded = await recordAgentHeartbeat(this.pool, meta.workspaceId, meta.user.id);
      sendJson(ws, "agent:heartbeat:ack", {
        ok: Boolean(recorded),
        lastHeartbeatAt: recorded?.lastHeartbeatAt ?? null,
      });
      return;
    }

    if (frame.type === "chat:sync") {
      const targetConversationId =
        meta.role === "visitor"
          ? meta.conversationId
          : typeof payload.conversationId === "string"
            ? payload.conversationId.trim()
            : "";

      if (!targetConversationId) {
        sendJson(ws, "error", { message: "conversationId is required" });
        return;
      }

      if (meta.role === "agent") {
        const conv = await getConversationForAgent(this.pool, targetConversationId, meta.workspaceId);
        if (!conv) {
          sendJson(ws, "error", { message: "Conversation not found" });
          return;
        }
      }

      const afterSeq =
        typeof payload.afterSeq === "number" && Number.isFinite(payload.afterSeq)
          ? Math.max(0, Math.floor(payload.afterSeq))
          : 0;
      const messages = await listMessages(this.pool, targetConversationId, afterSeq, {
        includeInternal: meta.role === "agent",
      });
      sendJson(ws, "chat:sync", { conversationId: targetConversationId, messages });
      return;
    }

    if (frame.type === "chat:send") {
      const body = typeof payload.body === "string" ? sanitizeText(payload.body) : "";
      if (!body || body.length > 4000) {
        sendJson(ws, "error", { message: "Message body must be between 1 and 4000 characters" });
        return;
      }

      const clientMsgId =
        typeof payload.clientMsgId === "string" && payload.clientMsgId.trim()
          ? payload.clientMsgId.trim()
          : randomUUID();

      if (meta.role === "visitor" && meta.conversationId) {
        const result = await addMessage(this.pool, {
          conversationId: meta.conversationId,
          senderType: "visitor",
          senderName: meta.visitorLabel ?? "Vizitator",
          body,
          clientMsgId,
        });
        sendJson(ws, "message:ack", {
          conversationId: meta.conversationId,
          clientMsgId,
          message: result.message,
          deduplicated: result.deduplicated,
        });
        if (!result.deduplicated) {
          this.broadcastMessage(meta.workspaceId, result.conversation, result.message);
        }
        return;
      }

      if (meta.role === "agent" && meta.user) {
        const conversationId =
          typeof payload.conversationId === "string" ? payload.conversationId.trim() : "";
        if (!conversationId) {
          sendJson(ws, "error", { message: "conversationId is required" });
          return;
        }
        const conv = await getConversationForAgent(this.pool, conversationId, meta.workspaceId);
        if (!conv) {
          sendJson(ws, "error", { message: "Conversation not found" });
          return;
        }
        const isInternalNote = payload.isInternalNote === true;
        if (!isInternalNote && conv.assignedAgentId && conv.assignedAgentId !== meta.user.id) {
          sendJson(ws, "error", {
            message: "Conversația este preluată de alt agent. Solicită transferul.",
          });
          return;
        }
        const result = await addMessage(this.pool, {
          conversationId,
          senderType: isInternalNote ? "internal_note" : "agent",
          senderUserId: meta.user.id,
          senderName: meta.user.name,
          body,
          clientMsgId,
        });
        sendJson(ws, "message:ack", {
          conversationId,
          clientMsgId,
          message: result.message,
          deduplicated: result.deduplicated,
        });
        if (!result.deduplicated) {
          this.broadcastMessage(meta.workspaceId, result.conversation, result.message);
        }
        return;
      }
    }

    sendJson(ws, "error", { message: `Unsupported event type: ${frame.type}` });
  }

  broadcastConversationCreated(workspaceId: string, conversation: ConversationRecord): void {
    const agents = this.agentSockets.get(workspaceId);
    if (!agents) {
      return;
    }
    for (const ws of agents) {
      sendJson(ws, "conversation:created", { conversation });
    }
  }

  broadcastConversationUpdated(workspaceId: string, conversation: ConversationRecord): void {
    const agents = this.agentSockets.get(workspaceId);
    if (agents) {
      for (const ws of agents) {
        sendJson(ws, "conversation:updated", { conversation });
      }
    }
    const visitors = this.visitorSockets.get(conversation.id);
    if (visitors) {
      for (const ws of visitors) {
        sendJson(ws, "conversation:updated", {
          conversation: {
            id: conversation.id,
            status: conversation.status,
            priority: conversation.priority,
            lastSeq: conversation.lastSeq,
          },
        });
      }
    }
  }

  broadcastPresenceUpdated(workspaceId: string, agent: AgentMemberRecord): void {
    const agents = this.agentSockets.get(workspaceId);
    if (!agents) {
      return;
    }
    for (const ws of agents) {
      sendJson(ws, "presence:updated", { agent });
    }
  }

  broadcastMessage(
    workspaceId: string,
    conversation: ConversationRecord,
    message: MessageRecord
  ): void {
    const agents = this.agentSockets.get(workspaceId);
    if (agents) {
      for (const ws of agents) {
        sendJson(ws, "message:new", { conversation, message });
      }
    }
    if (message.senderType === "internal_note") {
      return;
    }
    const visitors = this.visitorSockets.get(conversation.id);
    if (visitors) {
      for (const ws of visitors) {
        sendJson(ws, "message:new", {
          conversation: {
            id: conversation.id,
            status: conversation.status,
            lastSeq: conversation.lastSeq,
          },
          message,
        });
      }
    }
  }

  async close(): Promise<void> {
    for (const client of this.wss.clients) {
      client.close();
    }
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
