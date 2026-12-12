CREATE TABLE IF NOT EXISTS downloads (
  video_id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  source_text TEXT NOT NULL DEFAULT '',
  file_size INTEGER,
  r2_key TEXT,
  cached_at TEXT,
  expires_at TEXT,
  download_count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_downloaded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_downloads_last_downloaded
  ON downloads (last_downloaded_at DESC);

CREATE INDEX IF NOT EXISTS idx_downloads_expires_at
  ON downloads (expires_at)
  WHERE r2_key IS NOT NULL;
