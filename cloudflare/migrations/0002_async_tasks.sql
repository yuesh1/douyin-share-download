CREATE TABLE IF NOT EXISTS tasks (
  task_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  source_text TEXT NOT NULL,
  video_id TEXT,
  title TEXT,
  file_size INTEGER,
  cached INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  error TEXT,
  error_status INTEGER,
  webhook_url TEXT,
  webhook_status TEXT,
  webhook_http_status INTEGER,
  webhook_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_created_at
  ON tasks (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tasks_status_created_at
  ON tasks (status, created_at DESC);
