import type { Pool } from "pg";
import type { RealtimeHub } from "./realtime.js";
import {
  reassignAgentConversationsTx,
  type ConversationRecord,
  type MessageRecord,
} from "./service.js";

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export interface TimedOutAgentRecord {
  workspaceId: string;
  userId: string;
}

export interface FailoverReassignment {
  conversation: ConversationRecord;
  systemMessage: MessageRecord;
  newAgentId: string | null;
  newAgentName: string | null;
}

export async function recordAgentHeartbeat(
  pool: Pool,
  workspaceId: string,
  userId: string,
  clock: Clock = systemClock
): Promise<{ lastHeartbeatAt: string } | null> {
  const now = clock.now();
  const { rows } = await pool.query<{ last_heartbeat_at: Date | string }>(
    `UPDATE workspace_members
     SET last_heartbeat_at = $3,
         presence_updated_at = $3
     WHERE workspace_id = $1 AND user_id = $2
     RETURNING last_heartbeat_at`,
    [workspaceId, userId, now]
  );

  if (!rows[0]) {
    return null;
  }

  const ts = rows[0].last_heartbeat_at;
  return {
    lastHeartbeatAt: ts instanceof Date ? ts.toISOString() : new Date(ts).toISOString(),
  };
}

export async function processAgentHeartbeatTimeouts(
  pool: Pool,
  options: {
    timeoutMs?: number;
    clock?: Clock;
    realtime?: RealtimeHub;
  } = {}
): Promise<{
  timedOutAgents: TimedOutAgentRecord[];
  reassigned: FailoverReassignment[];
}> {
  const clock = options.clock ?? systemClock;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const now = clock.now();
  const cutoff = new Date(now.getTime() - timeoutMs);

  const client = await pool.connect();
  const timedOutAgents: TimedOutAgentRecord[] = [];
  const reassigned: FailoverReassignment[] = [];
  try {
    await client.query("BEGIN");

    const { rows } = await client.query<{ workspace_id: string; user_id: string }>(
      `SELECT workspace_id, user_id
       FROM workspace_members
       WHERE role = 'agent'
         AND presence_status = 'online'
         AND last_heartbeat_at IS NOT NULL
         AND last_heartbeat_at <= $1
       FOR UPDATE SKIP LOCKED`,
      [cutoff]
    );

    for (const row of rows) {
      await client.query(
        `UPDATE workspace_members
         SET presence_status = 'pauză',
             presence_updated_at = $3,
             last_heartbeat_at = NULL
         WHERE workspace_id = $1 AND user_id = $2`,
        [row.workspace_id, row.user_id, now]
      );
      timedOutAgents.push({
        workspaceId: row.workspace_id,
        userId: row.user_id,
      });

      const moved = await reassignAgentConversationsTx(client, {
        workspaceId: row.workspace_id,
        timedOutAgentId: row.user_id,
        now,
      });
      reassigned.push(...moved);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  if (options.realtime) {
    for (const item of reassigned) {
      options.realtime.broadcastMessage(
        item.conversation.workspaceId,
        item.conversation,
        item.systemMessage
      );
      options.realtime.broadcastConversationUpdated(
        item.conversation.workspaceId,
        item.conversation
      );
    }
  }

  return { timedOutAgents, reassigned };
}
