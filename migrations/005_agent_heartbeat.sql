ALTER TABLE workspace_members
  ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_workspace_members_heartbeat
  ON workspace_members(presence_status, last_heartbeat_at)
  WHERE role = 'agent' AND last_heartbeat_at IS NOT NULL;
