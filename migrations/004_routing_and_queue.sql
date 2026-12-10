ALTER TABLE workspace_members
  ADD COLUMN IF NOT EXISTS skills TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS first_agent_response_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_conversations_wait_history
  ON conversations(workspace_id, first_agent_response_at DESC)
  WHERE first_agent_response_at IS NOT NULL;
