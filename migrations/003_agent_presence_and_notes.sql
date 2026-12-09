ALTER TABLE workspace_members
  ADD COLUMN IF NOT EXISTS presence_status TEXT NOT NULL DEFAULT 'online'
    CHECK (presence_status IN ('online', 'ocupat', 'pauză')),
  ADD COLUMN IF NOT EXISTS max_concurrent_chats INTEGER NOT NULL DEFAULT 3
    CHECK (max_concurrent_chats >= 1 AND max_concurrent_chats <= 50),
  ADD COLUMN IF NOT EXISTS presence_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS assigned_agent_id UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_conversations_assigned_agent
  ON conversations(workspace_id, assigned_agent_id, status);

ALTER TABLE messages
  DROP CONSTRAINT IF EXISTS messages_sender_type_check;

ALTER TABLE messages
  ADD CONSTRAINT messages_sender_type_check
    CHECK (sender_type IN ('visitor', 'agent', 'system', 'internal_note'));
