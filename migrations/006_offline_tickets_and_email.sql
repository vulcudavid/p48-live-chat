ALTER TABLE conversations
  DROP CONSTRAINT IF EXISTS conversations_status_check;

ALTER TABLE conversations
  ADD CONSTRAINT conversations_status_check
    CHECK (status IN ('open', 'offline_ticket', 'resolved'));

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS visitor_email TEXT;

CREATE TABLE IF NOT EXISTS email_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ticket_confirmation', 'agent_reply')),
  delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('smtp', 'outbox')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('sent', 'queued', 'failed')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_email_outbox_conversation
  ON email_outbox(conversation_id, created_at DESC);
