import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";

export type ConversationStatus = "open" | "resolved";
export type ConversationPriority = "urgentă" | "normală" | "scăzută";
export type SenderType = "visitor" | "agent" | "system";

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
  category: string | null;
  status: ConversationStatus;
  priority: ConversationPriority;
  assignedAgentId: string | null;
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
  category: string | null;
  status: ConversationStatus;
  priority: ConversationPriority;
  assigned_agent_id: string | null;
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
    category: row.category,
    status: row.status,
    priority: row.priority,
    assignedAgentId: row.assigned_agent_id,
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
  if (normalized === "open" || normalized === "resolved") {
    return normalized;
  }
  return null;
}

export function hashVisitorToken(rawToken: string, secret: string): string {
  return createHmac("sha256", secret).update(rawToken).digest("hex");
}

export function createVisitorToken(): string {
  return randomBytes(24).toString("base64url");
}

const CONVERSATION_COLUMNS = `
  id, workspace_id, visitor_label, category, status, priority,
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
           status = 'open',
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
           last_message_at = NOW(),
           last_message_preview = $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING ${CONVERSATION_COLUMNS}`,
      [params.conversationId, preview, params.senderUserId ?? null]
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

export async function createOrResumeVisitorConversation(
  pool: Pool,
  secret: string,
  params: {
    workspaceId: string;
    visitorToken?: string;
    category?: string;
    pageUrl?: string;
    initialMessage?: string;
    clientMsgId?: string;
    forceNew?: boolean;
  }
): Promise<{
  visitorToken: string;
  conversation: ConversationRecord;
  messages: MessageRecord[];
  created: boolean;
}> {
  const rawToken = params.visitorToken?.trim() || createVisitorToken();
  const tokenHash = hashVisitorToken(rawToken, secret);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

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
           WHERE conversation_id = $1
           ORDER BY seq ASC`,
          [existingConv.id]
        );
        await client.query("COMMIT");
        return {
          visitorToken: rawToken,
          conversation: existingConv,
          messages: messagesRes.rows.map(mapMessage),
          created: false,
        };
      }
    }

    const visitorLabel = `Vizitator #${tokenHash.slice(0, 4).toUpperCase()}`;
    const category = params.category?.trim() || null;
    const pageUrl = params.pageUrl?.trim() || null;

    const inserted = await client.query<ConversationRow>(
      `INSERT INTO conversations (workspace_id, visitor_token_hash, visitor_label, category, page_url)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${CONVERSATION_COLUMNS}`,
      [params.workspaceId, tokenHash, visitorLabel, category, pageUrl]
    );

    let conversation = mapConversation(inserted.rows[0]!);
    const messages: MessageRecord[] = [];

    const initialText = params.initialMessage?.trim();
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
    `SELECT ${CONVERSATION_COLUMNS}
     FROM conversations
     WHERE id = $1 AND workspace_id = $2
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
  const conditions = ["workspace_id = $1"];
  const values: unknown[] = [workspaceId];

  if (filters.status) {
    values.push(filters.status);
    conditions.push(`status = $${values.length}`);
  }
  if (filters.priority) {
    values.push(filters.priority);
    conditions.push(`priority = $${values.length}`);
  }

  const { rows } = await pool.query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS}
     FROM conversations
     WHERE ${conditions.join(" AND ")}
     ORDER BY
       CASE status WHEN 'open' THEN 0 ELSE 1 END ASC,
       CASE priority WHEN 'urgentă' THEN 1 WHEN 'normală' THEN 2 ELSE 3 END ASC,
       last_message_at DESC`,
    values
  );

  return rows.map(mapConversation);
}

export async function listMessages(
  pool: Pool,
  conversationId: string,
  afterSeq: number = 0
): Promise<MessageRecord[]> {
  const { rows } = await pool.query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     FROM messages
     WHERE conversation_id = $1 AND seq > $2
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
