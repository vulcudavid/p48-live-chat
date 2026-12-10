import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  routeConversation,
  type AgentRoutingState,
  type QueueEntry,
} from "./router.js";
import { sanitizeText } from "./sanitize.js";

export type ConversationStatus = "open" | "offline_ticket" | "resolved";
export type ConversationPriority = "urgentă" | "normală" | "scăzută";
export type SenderType = "visitor" | "agent" | "system" | "internal_note";
export type AgentPresenceStatus = "online" | "ocupat" | "pauză";

export interface AgentMemberRecord {
  userId: string;
  name: string;
  email: string;
  role: string;
  presenceStatus: AgentPresenceStatus;
  maxConcurrentChats: number;
  activeConversationsCount: number;
  skills: string[];
  presenceUpdatedAt: string;
}

export interface WidgetRoutingInfo {
  queued: boolean;
  queuePosition: number;
  estimatedWaitSeconds: number;
  category: string | null;
}

export interface WorkspaceRecord {
  id: string;
  slug: string;
  name: string;
  publicKey: string;
  allowedOrigins: string[];
}

export interface ConversationRecord {
  id: string;
  workspaceId: string;
  visitorLabel: string;
  visitorEmail: string | null;
  category: string | null;
  status: ConversationStatus;
  priority: ConversationPriority;
  assignedAgentId: string | null;
  assignedAgentName: string | null;
  pageUrl: string | null;
  lastSeq: number;
  unreadAgentCount: number;
  lastMessageAt: string;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  seq: number;
  clientMsgId: string;
  senderType: SenderType;
  senderUserId: string | null;
  senderName: string;
  body: string;
  createdAt: string;
}

export interface CannedResponseRecord {
  id: string;
  workspaceId: string;
  slug: string;
  category: string;
  title: string;
  shortcut: string;
  body: string;
  quickPrompt: string;
  sortOrder: number;
}

interface WorkspaceRow {
  id: string;
  slug: string;
  name: string;
  public_key: string;
  allowed_origins: string[];
}

interface ConversationRow {
  id: string;
  workspace_id: string;
  visitor_label: string;
  visitor_email?: string | null;
  category: string | null;
  status: ConversationStatus;
  priority: ConversationPriority;
  assigned_agent_id: string | null;
  assigned_agent_name?: string | null;
  page_url: string | null;
  last_seq: string | number;
  unread_agent_count: number;
  last_message_at: Date | string;
  last_message_preview: string;
  created_at: Date | string;
  updated_at: Date | string;
  resolved_at: Date | string | null;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  seq: string | number;
  client_msg_id: string;
  sender_type: SenderType;
  sender_user_id: string | null;
  sender_name: string;
  body: string;
  created_at: Date | string;
}

interface CannedResponseRow {
  id: string;
  workspace_id: string;
  slug: string;
  category: string;
  title: string;
  shortcut: string;
  body: string;
  quick_prompt: string;
  sort_order: number;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapWorkspace(row: WorkspaceRow): WorkspaceRecord {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    publicKey: row.public_key,
    allowedOrigins: row.allowed_origins ?? [],
  };
}

function mapConversation(row: ConversationRow): ConversationRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    visitorLabel: row.visitor_label,
    visitorEmail: row.visitor_email ?? null,
    category: row.category,
    status: row.status,
    priority: row.priority,
    assignedAgentId: row.assigned_agent_id,
    assignedAgentName: row.assigned_agent_name ?? null,
    pageUrl: row.page_url,
    lastSeq: Number(row.last_seq),
    unreadAgentCount: row.unread_agent_count,
    lastMessageAt: toIso(row.last_message_at),
    lastMessagePreview: row.last_message_preview,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    resolvedAt: row.resolved_at ? toIso(row.resolved_at) : null,
  };
}

function mapMessage(row: MessageRow): MessageRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    seq: Number(row.seq),
    clientMsgId: row.client_msg_id,
    senderType: row.sender_type,
    senderUserId: row.sender_user_id,
    senderName: row.sender_name,
    body: row.body,
    createdAt: toIso(row.created_at),
  };
}

function mapCannedResponse(row: CannedResponseRow): CannedResponseRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    slug: row.slug,
    category: row.category,
    title: row.title,
    shortcut: row.shortcut,
    body: row.body,
    quickPrompt: row.quick_prompt,
    sortOrder: row.sort_order,
  };
}

export function normalizePriority(raw: unknown): ConversationPriority | null {
  if (typeof raw !== "string") {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "urgentă" || normalized === "urgenta") {
    return "urgentă";
  }
  if (normalized === "normală" || normalized === "normala") {
    return "normală";
  }
  if (normalized === "scăzută" || normalized === "scazuta") {
    return "scăzută";
  }
  return null;
}

export function normalizeStatus(raw: unknown): ConversationStatus | null {
  if (typeof raw !== "string") {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "open" || normalized === "resolved" || normalized === "offline_ticket") {
    return normalized;
  }
  return null;
}

export function normalizePresenceStatus(raw: unknown): AgentPresenceStatus | null {
  if (typeof raw !== "string") {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "online" || normalized === "ocupat") {
    return normalized;
  }
  if (normalized === "pauză" || normalized === "pauza") {
    return "pauză";
  }
  return null;
}

export function renderCannedTemplate(
  template: string,
  vars: { agentName?: string | null; category?: string | null }
): string {
  const agentName = vars.agentName?.trim() || "Agent";
  const category = vars.category?.trim() || "General";
  return template
    .replace(/\{\{\s*agent_name\s*\}\}/g, agentName)
    .replace(/\{\{\s*category\s*\}\}/g, category);
}

export function hashVisitorToken(rawToken: string, secret: string): string {
  return createHmac("sha256", secret).update(rawToken).digest("hex");
}

export function createVisitorToken(): string {
  return randomBytes(24).toString("base64url");
}

const CONVERSATION_COLUMNS = `
  id, workspace_id, visitor_label, visitor_email, category, status, priority,
  assigned_agent_id, page_url, last_seq, unread_agent_count,
  last_message_at, last_message_preview, created_at, updated_at, resolved_at
`;

const MESSAGE_COLUMNS = `
  id, conversation_id, seq, client_msg_id, sender_type,
  sender_user_id, sender_name, body, created_at
`;

export async function getWorkspaceByPublicKey(
  pool: Pool,
  publicKey: string
): Promise<WorkspaceRecord | null> {
  const key = publicKey.trim();
  if (!key) {
    return null;
  }
  const { rows } = await pool.query<WorkspaceRow>(
    `SELECT id, slug, name, public_key, allowed_origins
     FROM workspaces
     WHERE public_key = $1
     LIMIT 1`,
    [key]
  );
  return rows[0] ? mapWorkspace(rows[0]) : null;
}

export async function getDefaultWorkspaceForAgent(
  pool: Pool,
  userId: string
): Promise<WorkspaceRecord | null> {
  const memberRows = await pool.query<WorkspaceRow>(
    `SELECT w.id, w.slug, w.name, w.public_key, w.allowed_origins
     FROM workspace_members wm
     JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.user_id = $1
     ORDER BY w.created_at ASC
     LIMIT 1`,
    [userId]
  );
  if (memberRows.rows[0]) {
    return mapWorkspace(memberRows.rows[0]);
  }

  const fallback = await pool.query<WorkspaceRow>(
    `SELECT id, slug, name, public_key, allowed_origins
     FROM workspaces
     WHERE slug = 'camin-pilot'
     LIMIT 1`
  );
  return fallback.rows[0] ? mapWorkspace(fallback.rows[0]) : null;
}

export async function isWorkspaceAgent(
  pool: Pool,
  workspaceId: string,
  userId: string
): Promise<boolean> {
  const { rows } = await pool.query<{ exists: number }>(
    `SELECT 1 AS exists
     FROM workspace_members
     WHERE workspace_id = $1 AND user_id = $2
     LIMIT 1`,
    [workspaceId, userId]
  );
  return rows.length > 0;
}

export async function listCannedResponses(
  pool: Pool,
  workspaceId: string
): Promise<CannedResponseRecord[]> {
  const { rows } = await pool.query<CannedResponseRow>(
    `SELECT id, workspace_id, slug, category, title, shortcut, body, quick_prompt, sort_order
     FROM canned_responses
     WHERE workspace_id = $1
     ORDER BY sort_order ASC, title ASC`,
    [workspaceId]
  );
  return rows.map(mapCannedResponse);
}

export async function upsertCannedResponse(
  pool: Pool,
  workspaceId: string,
  input: {
    slug: string;
    category: string;
    title: string;
    shortcut: string;
    body: string;
    quickPrompt: string;
    sortOrder?: number;
  }
): Promise<CannedResponseRecord> {
  const { rows } = await pool.query<CannedResponseRow>(
    `INSERT INTO canned_responses (workspace_id, slug, category, title, shortcut, body, quick_prompt, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (workspace_id, slug) DO UPDATE SET
       category = EXCLUDED.category,
       title = EXCLUDED.title,
       shortcut = EXCLUDED.shortcut,
       body = EXCLUDED.body,
       quick_prompt = EXCLUDED.quick_prompt,
       sort_order = EXCLUDED.sort_order,
       updated_at = NOW()
     RETURNING id, workspace_id, slug, category, title, shortcut, body, quick_prompt, sort_order`,
    [
      workspaceId,
      input.slug.trim(),
      input.category.trim(),
      input.title.trim(),
      input.shortcut.trim(),
      input.body.trim(),
      input.quickPrompt.trim(),
      input.sortOrder ?? 100,
    ]
  );
  return mapCannedResponse(rows[0]!);
}

async function insertMessageTx(
  client: PoolClient,
  params: {
    conversationId: string;
    senderType: SenderType;
    senderUserId?: string | null;
    senderName: string;
    body: string;
    clientMsgId: string;
  }
): Promise<{ message: MessageRecord; conversation: ConversationRecord; deduplicated: boolean }> {
  // Serialize concurrent writes & dedup checks per conversation row
  await client.query(
    `SELECT id FROM conversations WHERE id = $1 FOR UPDATE`,
    [params.conversationId]
  );

  const existingMsg = await client.query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     FROM messages
     WHERE conversation_id = $1 AND client_msg_id = $2
     LIMIT 1`,
    [params.conversationId, params.clientMsgId]
  );

  if (existingMsg.rows[0]) {
    const convRes = await client.query<ConversationRow>(
      `SELECT ${CONVERSATION_COLUMNS} FROM conversations WHERE id = $1 LIMIT 1`,
      [params.conversationId]
    );
    return {
      message: mapMessage(existingMsg.rows[0]),
      conversation: mapConversation(convRes.rows[0]!),
      deduplicated: true,
    };
  }

  const trimmedBody = params.body.trim();
  const preview = trimmedBody.slice(0, 140);

  let convRes;
  if (params.senderType === "visitor") {
    convRes = await client.query<ConversationRow>(
      `UPDATE conversations
       SET last_seq = last_seq + 1,
           unread_agent_count = unread_agent_count + 1,
           status = CASE WHEN status = 'offline_ticket' THEN 'offline_ticket' ELSE 'open' END,
           resolved_at = NULL,
           last_message_at = NOW(),
           last_message_preview = $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING ${CONVERSATION_COLUMNS}`,
      [params.conversationId, preview]
    );
  } else if (params.senderType === "agent") {
    convRes = await client.query<ConversationRow>(
      `UPDATE conversations
       SET last_seq = last_seq + 1,
           unread_agent_count = 0,
           assigned_agent_id = COALESCE(assigned_agent_id, $3),
           first_agent_response_at = COALESCE(first_agent_response_at, NOW()),
           last_message_at = NOW(),
           last_message_preview = $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING ${CONVERSATION_COLUMNS}`,
      [params.conversationId, preview, params.senderUserId ?? null]
    );
  } else if (params.senderType === "internal_note") {
    convRes = await client.query<ConversationRow>(
      `UPDATE conversations
       SET last_seq = last_seq + 1,
           updated_at = NOW()
       WHERE id = $1
       RETURNING ${CONVERSATION_COLUMNS}`,
      [params.conversationId]
    );
  } else {
    convRes = await client.query<ConversationRow>(
      `UPDATE conversations
       SET last_seq = last_seq + 1,
           last_message_at = NOW(),
           last_message_preview = $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING ${CONVERSATION_COLUMNS}`,
      [params.conversationId, preview]
    );
  }

  const updatedConv = convRes.rows[0];
  if (!updatedConv) {
    throw new Error("Conversation not found");
  }

  const msgRes = await client.query<MessageRow>(
    `INSERT INTO messages (
       conversation_id, seq, client_msg_id, sender_type, sender_user_id, sender_name, body
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING ${MESSAGE_COLUMNS}`,
    [
      params.conversationId,
      Number(updatedConv.last_seq),
      params.clientMsgId,
      params.senderType,
      params.senderUserId ?? null,
      params.senderName,
      trimmedBody,
    ]
  );

  return {
    message: mapMessage(msgRes.rows[0]!),
    conversation: mapConversation(updatedConv),
    deduplicated: false,
  };
}

export async function addMessage(
  pool: Pool,
  params: {
    conversationId: string;
    senderType: SenderType;
    senderUserId?: string | null;
    senderName: string;
    body: string;
    clientMsgId: string;
  }
): Promise<{ message: MessageRecord; conversation: ConversationRecord; deduplicated: boolean }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await insertMessageTx(client, params);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function getHistoricalWaitSamplesSeconds(
  pool: Pool | PoolClient,
  workspaceId: string,
  limit = 20
): Promise<number[]> {
  const { rows } = await pool.query<{ wait_seconds: string | number }>(
    `SELECT EXTRACT(EPOCH FROM (first_agent_response_at - created_at)) AS wait_seconds
     FROM conversations
     WHERE workspace_id = $1
       AND first_agent_response_at IS NOT NULL
       AND first_agent_response_at > created_at
     ORDER BY first_agent_response_at DESC
     LIMIT $2`,
    [workspaceId, limit]
  );
  // Oldest -> newest so recency weighting in estimateWaitTimeSeconds gives highest weight to latest
  return rows
    .map((r) => Number(r.wait_seconds))
    .filter((n) => Number.isFinite(n) && n > 0)
    .reverse();
}

async function loadRoutingContextTx(
  client: PoolClient,
  workspaceId: string
): Promise<{
  agents: AgentRoutingState[];
  queue: QueueEntry[];
  waitHistorySeconds: number[];
}> {
  const agentsRes = await client.query<{
    user_id: string;
    presence_status: AgentPresenceStatus;
    max_concurrent_chats: number;
    skills: string[] | null;
    active_conversations_count: number;
  }>(
    `SELECT wm.user_id, wm.presence_status, wm.max_concurrent_chats, wm.skills,
            (
              SELECT COUNT(*)::int
              FROM conversations c
              WHERE c.workspace_id = wm.workspace_id
                AND c.assigned_agent_id = wm.user_id
                AND c.status = 'open'
            ) AS active_conversations_count
     FROM workspace_members wm
     JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id = $1
       AND u.is_active = TRUE
       AND wm.role = 'agent'`,
    [workspaceId]
  );

  const queueRes = await client.query<{
    id: string;
    priority: ConversationPriority;
    page_url: string | null;
    created_at: Date | string;
    is_returning: boolean;
  }>(
    `SELECT c.id, c.priority, c.page_url, c.created_at,
            EXISTS (
              SELECT 1 FROM conversations c_prev
              WHERE c_prev.workspace_id = c.workspace_id
                AND c_prev.visitor_token_hash = c.visitor_token_hash
                AND c_prev.id <> c.id
            ) AS is_returning
     FROM conversations c
     WHERE c.workspace_id = $1
       AND c.status = 'open'
       AND c.assigned_agent_id IS NULL`,
    [workspaceId]
  );

  const waitHistorySeconds = await getHistoricalWaitSamplesSeconds(client, workspaceId);

  return {
    agents: agentsRes.rows.map((r) => ({
      userId: r.user_id,
      presenceStatus: r.presence_status,
      activeConversationsCount: Number(r.active_conversations_count),
      maxConcurrentChats: Number(r.max_concurrent_chats),
      skills: r.skills ?? [],
    })),
    queue: queueRes.rows.map((r) => ({
      conversationId: r.id,
      priority: r.priority,
      pageUrl: r.page_url,
      isReturningVisitor: Boolean(r.is_returning),
      createdAtMs: r.created_at instanceof Date ? r.created_at.getTime() : new Date(r.created_at).getTime(),
    })),
    waitHistorySeconds,
  };
}

export async function createOrResumeVisitorConversation(
  pool: Pool,
  secret: string,
  params: {
    workspaceId: string;
    visitorToken?: string;
    visitorName?: string;
    category?: string;
    pageUrl?: string;
    initialMessage?: string;
    clientMsgId?: string;
    forceNew?: boolean;
    autoRoute?: boolean;
  }
): Promise<{
  visitorToken: string;
  conversation: ConversationRecord;
  messages: MessageRecord[];
  created: boolean;
  routing: WidgetRoutingInfo;
}> {
  const rawToken = params.visitorToken?.trim() || createVisitorToken();
  const tokenHash = hashVisitorToken(rawToken, secret);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const priorRes = await client.query<{ has_prior: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM conversations
         WHERE workspace_id = $1 AND visitor_token_hash = $2
       ) AS has_prior`,
      [params.workspaceId, tokenHash]
    );
    const isReturningVisitor = Boolean(priorRes.rows[0]?.has_prior);

    if (!params.forceNew && params.visitorToken?.trim()) {
      const existingRes = await client.query<ConversationRow>(
        `SELECT ${CONVERSATION_COLUMNS}
         FROM conversations
         WHERE workspace_id = $1
           AND visitor_token_hash = $2
           AND status = 'open'
         ORDER BY last_message_at DESC
         LIMIT 1`,
        [params.workspaceId, tokenHash]
      );
      if (existingRes.rows[0]) {
        const existingConv = mapConversation(existingRes.rows[0]);
        const messagesRes = await client.query<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS}
           FROM messages
           WHERE conversation_id = $1 AND sender_type <> 'internal_note'
           ORDER BY seq ASC`,
          [existingConv.id]
        );

        let routing: WidgetRoutingInfo = {
          queued: false,
          queuePosition: 0,
          estimatedWaitSeconds: 0,
          category: existingConv.category,
        };
        if (!existingConv.assignedAgentId) {
          const ctx = await loadRoutingContextTx(client, params.workspaceId);
          const decision = routeConversation({
            agents: [],
            queue: ctx.queue,
            request: {
              conversationId: existingConv.id,
              category: existingConv.category,
              priority: existingConv.priority,
              pageUrl: existingConv.pageUrl,
              isReturningVisitor,
              createdAtMs: new Date(existingConv.createdAt).getTime(),
            },
            waitHistorySeconds: ctx.waitHistorySeconds,
          });
          routing = {
            queued: true,
            queuePosition: decision.queuePosition,
            estimatedWaitSeconds: decision.estimatedWaitSeconds,
            category: existingConv.category,
          };
        }

        await client.query("COMMIT");
        return {
          visitorToken: rawToken,
          conversation: existingConv,
          messages: messagesRes.rows.map(mapMessage),
          created: false,
          routing,
        };
      }
    }

    const cleanVisitorName = params.visitorName
      ? sanitizeText(params.visitorName).slice(0, 60)
      : "";
    const visitorLabel = cleanVisitorName
      ? `${cleanVisitorName} (#${tokenHash.slice(0, 4).toUpperCase()})`
      : `Vizitator #${tokenHash.slice(0, 4).toUpperCase()}`;
    const pageUrl = params.pageUrl?.trim() || null;
    const initialText = params.initialMessage?.trim();

    const routingCtx = await loadRoutingContextTx(client, params.workspaceId);
    const newId = randomUUID();
    const decision = routeConversation({
      agents: params.autoRoute === false ? [] : routingCtx.agents,
      queue: routingCtx.queue,
      request: {
        conversationId: newId,
        category: params.category?.trim() || null,
        priority: "normală",
        pageUrl,
        initialMessage: initialText ?? null,
        isReturningVisitor,
        createdAtMs: Date.now(),
      },
      waitHistorySeconds: routingCtx.waitHistorySeconds,
    });

    const inserted = await client.query<ConversationRow>(
      `INSERT INTO conversations (id, workspace_id, visitor_token_hash, visitor_label, category, page_url, assigned_agent_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${CONVERSATION_COLUMNS}`,
      [
        newId,
        params.workspaceId,
        tokenHash,
        visitorLabel,
        decision.department,
        pageUrl,
        decision.assignedAgentId,
      ]
    );

    let conversation = mapConversation(inserted.rows[0]!);
    const messages: MessageRecord[] = [];

    if (initialText) {
      const msgResult = await insertMessageTx(client, {
        conversationId: conversation.id,
        senderType: "visitor",
        senderName: visitorLabel,
        body: initialText,
        clientMsgId: params.clientMsgId?.trim() || randomUUID(),
      });
      conversation = msgResult.conversation;
      messages.push(msgResult.message);
    }

    await client.query("COMMIT");
    return {
      visitorToken: rawToken,
      conversation,
      messages,
      created: true,
      routing: {
        queued: decision.queued,
        queuePosition: decision.queuePosition,
        estimatedWaitSeconds: decision.estimatedWaitSeconds,
        category: decision.department,
      },
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function getConversationForVisitor(
  pool: Pool,
  secret: string,
  conversationId: string,
  workspaceId: string,
  visitorToken: string
): Promise<ConversationRecord | null> {
  if (!visitorToken.trim()) {
    return null;
  }
  const tokenHash = hashVisitorToken(visitorToken.trim(), secret);
  const { rows } = await pool.query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS}
     FROM conversations
     WHERE id = $1 AND workspace_id = $2 AND visitor_token_hash = $3
     LIMIT 1`,
    [conversationId, workspaceId, tokenHash]
  );
  return rows[0] ? mapConversation(rows[0]) : null;
}

export async function getConversationForAgent(
  pool: Pool,
  conversationId: string,
  workspaceId: string
): Promise<ConversationRecord | null> {
  const { rows } = await pool.query<ConversationRow>(
    `SELECT c.id, c.workspace_id, c.visitor_label, c.visitor_email, c.category, c.status, c.priority,
            c.assigned_agent_id, u.name AS assigned_agent_name, c.page_url, c.last_seq,
            c.unread_agent_count, c.last_message_at, c.last_message_preview,
            c.created_at, c.updated_at, c.resolved_at
     FROM conversations c
     LEFT JOIN users u ON u.id = c.assigned_agent_id
     WHERE c.id = $1 AND c.workspace_id = $2
     LIMIT 1`,
    [conversationId, workspaceId]
  );
  return rows[0] ? mapConversation(rows[0]) : null;
}

export async function listConversations(
  pool: Pool,
  workspaceId: string,
  filters: { status?: ConversationStatus; priority?: ConversationPriority } = {}
): Promise<ConversationRecord[]> {
  const conditions = ["c.workspace_id = $1"];
  const values: unknown[] = [workspaceId];

  if (filters.status) {
    values.push(filters.status);
    conditions.push(`c.status = $${values.length}`);
  }
  if (filters.priority) {
    values.push(filters.priority);
    conditions.push(`c.priority = $${values.length}`);
  }

  const { rows } = await pool.query<ConversationRow>(
    `SELECT c.id, c.workspace_id, c.visitor_label, c.visitor_email, c.category, c.status, c.priority,
            c.assigned_agent_id, u.name AS assigned_agent_name, c.page_url, c.last_seq,
            c.unread_agent_count, c.last_message_at, c.last_message_preview,
            c.created_at, c.updated_at, c.resolved_at
     FROM conversations c
     LEFT JOIN users u ON u.id = c.assigned_agent_id
     WHERE ${conditions.join(" AND ")}
     ORDER BY
       CASE c.status WHEN 'open' THEN 0 ELSE 1 END ASC,
       CASE c.priority WHEN 'urgentă' THEN 1 WHEN 'normală' THEN 2 ELSE 3 END ASC,
       c.last_message_at DESC`,
    values
  );

  return rows.map(mapConversation);
}

export async function listVisitorHistory(
  pool: Pool,
  secret: string,
  workspaceId: string,
  visitorToken: string
): Promise<Array<ConversationRecord & { messages: MessageRecord[] }>> {
  if (!visitorToken.trim()) {
    return [];
  }
  const tokenHash = hashVisitorToken(visitorToken.trim(), secret);
  const { rows: convRows } = await pool.query<ConversationRow>(
    `SELECT c.id, c.workspace_id, c.visitor_label, c.visitor_email, c.category, c.status, c.priority,
            c.assigned_agent_id, u.name AS assigned_agent_name, c.page_url, c.last_seq,
            c.unread_agent_count, c.last_message_at, c.last_message_preview,
            c.created_at, c.updated_at, c.resolved_at
     FROM conversations c
     LEFT JOIN users u ON u.id = c.assigned_agent_id
     WHERE c.workspace_id = $1 AND c.visitor_token_hash = $2
     ORDER BY c.last_message_at DESC
     LIMIT 20`,
    [workspaceId, tokenHash]
  );

  if (convRows.length === 0) {
    return [];
  }

  const convIds = convRows.map((r) => r.id);
  const { rows: msgRows } = await pool.query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     FROM messages
     WHERE conversation_id = ANY($1::uuid[]) AND sender_type <> 'internal_note'
     ORDER BY seq ASC`,
    [convIds]
  );

  const byConv = new Map<string, MessageRecord[]>();
  for (const row of msgRows) {
    const mapped = mapMessage(row);
    const list = byConv.get(mapped.conversationId) ?? [];
    list.push(mapped);
    byConv.set(mapped.conversationId, list);
  }

  return convRows.map((row) => {
    const conv = mapConversation(row);
    return {
      ...conv,
      messages: byConv.get(conv.id) ?? [],
    };
  });
}

export async function listVisitorHistoryForAgent(
  pool: Pool,
  conversationId: string,
  workspaceId: string
): Promise<ConversationRecord[]> {
  const { rows } = await pool.query<ConversationRow>(
    `SELECT c2.id, c2.workspace_id, c2.visitor_label, c2.visitor_email, c2.category, c2.status, c2.priority,
            c2.assigned_agent_id, u.name AS assigned_agent_name, c2.page_url, c2.last_seq,
            c2.unread_agent_count, c2.last_message_at, c2.last_message_preview,
            c2.created_at, c2.updated_at, c2.resolved_at
     FROM conversations c1
     JOIN conversations c2
       ON c2.workspace_id = c1.workspace_id
      AND c2.visitor_token_hash = c1.visitor_token_hash
      AND c2.id <> c1.id
     LEFT JOIN users u ON u.id = c2.assigned_agent_id
     WHERE c1.id = $1 AND c1.workspace_id = $2
     ORDER BY c2.last_message_at DESC
     LIMIT 10`,
    [conversationId, workspaceId]
  );
  return rows.map(mapConversation);
}

export async function listMessages(
  pool: Pool,
  conversationId: string,
  afterSeq: number = 0,
  options: { includeInternal?: boolean } = {}
): Promise<MessageRecord[]> {
  const internalFilter = options.includeInternal ? "" : " AND sender_type <> 'internal_note'";
  const { rows } = await pool.query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     FROM messages
     WHERE conversation_id = $1 AND seq > $2${internalFilter}
     ORDER BY seq ASC`,
    [conversationId, afterSeq]
  );
  return rows.map(mapMessage);
}

export async function updateConversation(
  pool: Pool,
  conversationId: string,
  workspaceId: string,
  patch: {
    priority?: ConversationPriority;
    status?: ConversationStatus;
    assignedAgentId?: string | null;
    markRead?: boolean;
  }
): Promise<ConversationRecord | null> {
  const sets: string[] = ["updated_at = NOW()"];
  const values: unknown[] = [conversationId, workspaceId];

  if (patch.priority !== undefined) {
    values.push(patch.priority);
    sets.push(`priority = $${values.length}`);
  }
  if (patch.status !== undefined) {
    values.push(patch.status);
    sets.push(`status = $${values.length}`);
    sets.push(patch.status === "resolved" ? "resolved_at = NOW()" : "resolved_at = NULL");
  }
  if (patch.assignedAgentId !== undefined) {
    values.push(patch.assignedAgentId);
    sets.push(`assigned_agent_id = $${values.length}`);
  }
  if (patch.markRead) {
    sets.push("unread_agent_count = 0");
  }

  const { rows } = await pool.query<ConversationRow>(
    `UPDATE conversations
     SET ${sets.join(", ")}
     WHERE id = $1 AND workspace_id = $2
     RETURNING ${CONVERSATION_COLUMNS}`,
    values
  );

  return rows[0] ? mapConversation(rows[0]) : null;
}

export async function markConversationRead(
  pool: Pool,
  conversationId: string,
  workspaceId: string
): Promise<ConversationRecord | null> {
  return updateConversation(pool, conversationId, workspaceId, { markRead: true });
}

interface AgentMemberRow {
  user_id: string;
  name: string;
  email: string;
  role: string;
  presence_status: AgentPresenceStatus;
  max_concurrent_chats: number;
  active_conversations_count: number;
  skills: string[] | null;
  presence_updated_at: Date | string;
}

function mapAgentMember(row: AgentMemberRow): AgentMemberRecord {
  return {
    userId: row.user_id,
    name: row.name,
    email: row.email,
    role: row.role,
    presenceStatus: row.presence_status,
    maxConcurrentChats: Number(row.max_concurrent_chats),
    activeConversationsCount: Number(row.active_conversations_count),
    skills: row.skills ?? [],
    presenceUpdatedAt: toIso(row.presence_updated_at),
  };
}

export async function reassignAgentConversationsTx(
  client: PoolClient,
  params: {
    workspaceId: string;
    timedOutAgentId: string;
    now: Date;
  }
): Promise<
  Array<{
    conversation: ConversationRecord;
    systemMessage: MessageRecord;
    newAgentId: string | null;
    newAgentName: string | null;
  }>
> {
  const convsRes = await client.query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS}
     FROM conversations
     WHERE workspace_id = $1
       AND assigned_agent_id = $2
       AND status = 'open'
     ORDER BY created_at ASC
     FOR UPDATE`,
    [params.workspaceId, params.timedOutAgentId]
  );

  if (convsRes.rows.length === 0) {
    return [];
  }

  const results: Array<{
    conversation: ConversationRecord;
    systemMessage: MessageRecord;
    newAgentId: string | null;
    newAgentName: string | null;
  }> = [];

  for (const row of convsRes.rows) {
    const conv = mapConversation(row);
    const routingCtx = await loadRoutingContextTx(client, params.workspaceId);
    const eligibleAgents = routingCtx.agents.filter(
      (a) => a.userId !== params.timedOutAgentId
    );

    const decision = routeConversation({
      agents: eligibleAgents,
      queue: routingCtx.queue,
      request: {
        conversationId: conv.id,
        category: conv.category,
        priority: conv.priority,
        pageUrl: conv.pageUrl,
        isReturningVisitor: false,
        createdAtMs: new Date(conv.createdAt).getTime(),
      },
      waitHistorySeconds: routingCtx.waitHistorySeconds,
    });

    let newAgentName: string | null = null;
    if (decision.assignedAgentId) {
      const nameRes = await client.query<{ name: string }>(
        `SELECT name FROM users WHERE id = $1 LIMIT 1`,
        [decision.assignedAgentId]
      );
      newAgentName = nameRes.rows[0]?.name ?? "Agent";
    }

    await client.query(
      `UPDATE conversations
       SET assigned_agent_id = $2,
           updated_at = $3
       WHERE id = $1`,
      [conv.id, decision.assignedAgentId, params.now]
    );

    const systemBody = newAgentName
      ? `Te-am transferat la ${newAgentName} pentru a continua discuția.`
      : "Agentul s-a deconectat; conversația a fost repusă în coadă pentru următorul agent disponibil.";

    const msgResult = await insertMessageTx(client, {
      conversationId: conv.id,
      senderType: "system",
      senderName: "Sistem",
      body: systemBody,
      clientMsgId: `failover-${conv.id}-${params.now.getTime()}-${randomUUID().slice(0, 8)}`,
    });

    results.push({
      conversation: msgResult.conversation,
      systemMessage: msgResult.message,
      newAgentId: decision.assignedAgentId,
      newAgentName,
    });
  }

  return results;
}

export async function countOnlineAgents(
  pool: Pool,
  workspaceId: string
): Promise<number> {
  const { rows } = await pool.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
     FROM workspace_members wm
     JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id = $1
       AND u.is_active = TRUE
       AND wm.role = 'agent'
       AND wm.presence_status = 'online'`,
    [workspaceId]
  );
  return Number(rows[0]?.cnt ?? 0);
}

export async function createOfflineTicket(
  pool: Pool,
  secret: string,
  params: {
    workspaceId: string;
    visitorToken?: string;
    visitorName?: string;
    visitorEmail: string;
    category?: string;
    pageUrl?: string;
    message: string;
    clientMsgId?: string;
  }
): Promise<{
  visitorToken: string;
  conversation: ConversationRecord;
  message: MessageRecord;
}> {
  const rawToken = params.visitorToken?.trim() || createVisitorToken();
  const tokenHash = hashVisitorToken(rawToken, secret);
  const cleanVisitorName = params.visitorName
    ? sanitizeText(params.visitorName).slice(0, 60)
    : "";
  const visitorLabel = cleanVisitorName
    ? `${cleanVisitorName} (#${tokenHash.slice(0, 4).toUpperCase()})`
    : `Vizitator #${tokenHash.slice(0, 4).toUpperCase()}`;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const inserted = await client.query<ConversationRow>(
      `INSERT INTO conversations (
         workspace_id, visitor_token_hash, visitor_label, visitor_email, category, status, page_url
       )
       VALUES ($1, $2, $3, $4, $5, 'offline_ticket', $6)
       RETURNING ${CONVERSATION_COLUMNS}`,
      [
        params.workspaceId,
        tokenHash,
        visitorLabel,
        params.visitorEmail,
        params.category?.trim() || null,
        params.pageUrl?.trim() || null,
      ]
    );

    const conv = mapConversation(inserted.rows[0]!);
    const msgResult = await insertMessageTx(client, {
      conversationId: conv.id,
      senderType: "visitor",
      senderName: visitorLabel,
      body: params.message,
      clientMsgId: params.clientMsgId?.trim() || randomUUID(),
    });

    await client.query("COMMIT");
    return {
      visitorToken: rawToken,
      conversation: msgResult.conversation,
      message: msgResult.message,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function listWorkspaceAgents(
  pool: Pool,
  workspaceId: string
): Promise<AgentMemberRecord[]> {
  const { rows } = await pool.query<AgentMemberRow>(
    `SELECT wm.user_id, u.name, u.email, wm.role,
            wm.presence_status, wm.max_concurrent_chats, wm.skills, wm.presence_updated_at,
            (
              SELECT COUNT(*)::int
              FROM conversations c
              WHERE c.workspace_id = wm.workspace_id
                AND c.assigned_agent_id = wm.user_id
                AND c.status = 'open'
            ) AS active_conversations_count
     FROM workspace_members wm
     JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id = $1 AND u.is_active = TRUE
     ORDER BY u.name ASC`,
    [workspaceId]
  );
  return rows.map(mapAgentMember);
}

export async function updateAgentSkills(
  pool: Pool,
  workspaceId: string,
  userId: string,
  skills: string[]
): Promise<AgentMemberRecord | null> {
  const { rows } = await pool.query<{ user_id: string }>(
    `UPDATE workspace_members
     SET skills = $3
     WHERE workspace_id = $1 AND user_id = $2
     RETURNING user_id`,
    [workspaceId, userId, skills]
  );
  if (!rows[0]) {
    return null;
  }
  const agents = await listWorkspaceAgents(pool, workspaceId);
  return agents.find((a) => a.userId === userId) ?? null;
}

export async function updateAgentPresence(
  pool: Pool,
  workspaceId: string,
  userId: string,
  input: { presenceStatus: AgentPresenceStatus; maxConcurrentChats?: number }
): Promise<AgentMemberRecord | null> {
  const sets = ["presence_status = $3", "presence_updated_at = NOW()"];
  const values: unknown[] = [workspaceId, userId, input.presenceStatus];

  if (input.maxConcurrentChats !== undefined) {
    values.push(input.maxConcurrentChats);
    sets.push(`max_concurrent_chats = $${values.length}`);
  }

  const { rows } = await pool.query<{ user_id: string }>(
    `UPDATE workspace_members
     SET ${sets.join(", ")}
     WHERE workspace_id = $1 AND user_id = $2
     RETURNING user_id`,
    values
  );

  if (!rows[0]) {
    return null;
  }

  const agents = await listWorkspaceAgents(pool, workspaceId);
  return agents.find((a) => a.userId === userId) ?? null;
}

export async function claimConversation(
  pool: Pool,
  params: {
    conversationId: string;
    workspaceId: string;
    agentId: string;
    agentName: string;
  }
): Promise<
  | { ok: true; conversation: ConversationRecord }
  | { ok: false; code: 404 | 409; error: string }
> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const convRes = await client.query<ConversationRow>(
      `SELECT ${CONVERSATION_COLUMNS}
       FROM conversations
       WHERE id = $1 AND workspace_id = $2
       FOR UPDATE`,
      [params.conversationId, params.workspaceId]
    );
    const existing = convRes.rows[0];
    if (!existing) {
      await client.query("ROLLBACK");
      return { ok: false, code: 404, error: "Conversation not found" };
    }

    if (existing.assigned_agent_id === params.agentId) {
      await client.query("COMMIT");
      return {
        ok: true,
        conversation: { ...mapConversation(existing), assignedAgentName: params.agentName },
      };
    }

    if (existing.assigned_agent_id && existing.assigned_agent_id !== params.agentId) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        code: 409,
        error: "Conversația este deja preluată de alt agent",
      };
    }

    const limitRes = await client.query<{ max_concurrent_chats: number }>(
      `SELECT max_concurrent_chats
       FROM workspace_members
       WHERE workspace_id = $1 AND user_id = $2
       LIMIT 1`,
      [params.workspaceId, params.agentId]
    );
    const maxConcurrent = Number(limitRes.rows[0]?.max_concurrent_chats ?? 3);

    const activeRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt
       FROM conversations
       WHERE workspace_id = $1 AND assigned_agent_id = $2 AND status = 'open'`,
      [params.workspaceId, params.agentId]
    );
    const activeCount = Number(activeRes.rows[0]?.cnt ?? 0);

    if (activeCount >= maxConcurrent) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        code: 409,
        error: `Ai atins limita de conversații active simultane (${maxConcurrent})`,
      };
    }

    const updatedRes = await client.query<ConversationRow>(
      `UPDATE conversations
       SET assigned_agent_id = $3,
           unread_agent_count = 0,
           updated_at = NOW()
       WHERE id = $1 AND workspace_id = $2
       RETURNING ${CONVERSATION_COLUMNS}`,
      [params.conversationId, params.workspaceId, params.agentId]
    );

    await client.query("COMMIT");
    return {
      ok: true,
      conversation: {
        ...mapConversation(updatedRes.rows[0]!),
        assignedAgentName: params.agentName,
      },
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function transferConversation(
  pool: Pool,
  params: {
    conversationId: string;
    workspaceId: string;
    fromAgentName: string;
    targetAgentId?: string | null;
    category?: string | null;
  }
): Promise<
  | { ok: true; conversation: ConversationRecord; systemMessage: MessageRecord }
  | { ok: false; code: 400 | 404 | 409; error: string }
> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const convRes = await client.query<ConversationRow>(
      `SELECT ${CONVERSATION_COLUMNS}
       FROM conversations
       WHERE id = $1 AND workspace_id = $2
       FOR UPDATE`,
      [params.conversationId, params.workspaceId]
    );
    const existing = convRes.rows[0];
    if (!existing) {
      await client.query("ROLLBACK");
      return { ok: false, code: 404, error: "Conversation not found" };
    }

    let targetAgentName: string | null = null;
    if (params.targetAgentId) {
      const targetRes = await client.query<{ name: string; max_concurrent_chats: number }>(
        `SELECT u.name, wm.max_concurrent_chats
         FROM workspace_members wm
         JOIN users u ON u.id = wm.user_id
         WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND u.is_active = TRUE
         LIMIT 1`,
        [params.workspaceId, params.targetAgentId]
      );
      const target = targetRes.rows[0];
      if (!target) {
        await client.query("ROLLBACK");
        return { ok: false, code: 404, error: "Agentul țintă nu a fost găsit" };
      }
      targetAgentName = target.name;

      if (existing.assigned_agent_id !== params.targetAgentId) {
        const activeRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM conversations
           WHERE workspace_id = $1 AND assigned_agent_id = $2 AND status = 'open'`,
          [params.workspaceId, params.targetAgentId]
        );
        if (Number(activeRes.rows[0]?.cnt ?? 0) >= Number(target.max_concurrent_chats)) {
          await client.query("ROLLBACK");
          return {
            ok: false,
            code: 409,
            error: "Agentul țintă a atins limita de conversații active simultane",
          };
        }
      }
    }

    const sets = ["updated_at = NOW()"];
    const values: unknown[] = [params.conversationId, params.workspaceId];

    if (params.targetAgentId !== undefined) {
      values.push(params.targetAgentId || null);
      sets.push(`assigned_agent_id = $${values.length}`);
    }
    if (params.category !== undefined) {
      const cleanCat = params.category ? params.category.trim() : null;
      values.push(cleanCat);
      sets.push(`category = $${values.length}`);
    }

    await client.query(
      `UPDATE conversations
       SET ${sets.join(", ")}
       WHERE id = $1 AND workspace_id = $2`,
      values
    );

    const parts: string[] = [];
    if (targetAgentName) {
      parts.push(`către ${targetAgentName}`);
    } else if (params.targetAgentId === null) {
      parts.push("înapoi în coada comună");
    }
    if (params.category?.trim()) {
      parts.push(`categoria "${params.category.trim()}"`);
    }
    const summaryText =
      parts.length > 0
        ? `Conversația a fost transferată ${parts.join(", ")} de ${params.fromAgentName}.`
        : `Conversația a fost transferată de ${params.fromAgentName}.`;

    const msgResult = await insertMessageTx(client, {
      conversationId: params.conversationId,
      senderType: "system",
      senderName: "Sistem",
      body: summaryText,
      clientMsgId: `transfer-${randomUUID()}`,
    });

    await client.query("COMMIT");
    return {
      ok: true,
      conversation: {
        ...msgResult.conversation,
        assignedAgentName:
          params.targetAgentId !== undefined ? targetAgentName : null,
      },
      systemMessage: msgResult.message,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
