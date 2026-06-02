ALTER TABLE sessions ADD COLUMN refresh_expires_at TEXT;

CREATE INDEX IF NOT EXISTS idx_sessions_refresh_expires_at ON sessions(refresh_expires_at);
