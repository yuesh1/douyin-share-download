import type { DownloadRow, HistoryItem } from './types';

export function rowToHistoryItem(row: DownloadRow, nowMs = Date.now()): HistoryItem {
  const expiresMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
  const cached = Boolean(row.r2_key && Number.isFinite(expiresMs) && expiresMs > nowMs);
  return {
    videoId: row.video_id,
    title: row.title || '抖音视频',
    fileSize: row.file_size,
    cached,
    cachedAt: cached ? row.cached_at : null,
    expiresAt: cached ? row.expires_at : null,
    downloadCount: row.download_count,
    createdAt: row.created_at,
    lastDownloadedAt: row.last_downloaded_at,
    downloadUrl: `/videos/${encodeURIComponent(row.video_id)}`,
  };
}

export async function getDownloadRecord(db: D1Database, videoId: string): Promise<DownloadRow | null> {
  const row = await db
    .prepare('SELECT * FROM downloads WHERE video_id = ?')
    .bind(videoId)
    .first<DownloadRow>();
  return row ?? null;
}

export async function listDownloads(
  db: D1Database,
  limit = 50,
  offset = 0
): Promise<DownloadRow[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);
  const safeOffset = Math.max(Math.trunc(offset), 0);
  const result = await db
    .prepare(
      `SELECT * FROM downloads
       ORDER BY last_downloaded_at DESC
       LIMIT ? OFFSET ?`
    )
    .bind(safeLimit, safeOffset)
    .all<DownloadRow>();
  return result.results ?? [];
}

export async function recordDownloadEvent(
  db: D1Database,
  params: {
    videoId: string;
    title: string;
    sourceText: string;
    fileSize: number | null;
    nowIso: string;
  }
): Promise<void> {
  const trimmedSource = params.sourceText.trim().slice(0, 500);
  await db
    .prepare(
      `INSERT INTO downloads (
         video_id, title, source_text, file_size,
         download_count, created_at, last_downloaded_at
       )
       VALUES (?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(video_id) DO UPDATE SET
         title = CASE WHEN excluded.title != '' THEN excluded.title ELSE downloads.title END,
         source_text = CASE WHEN excluded.source_text != '' THEN excluded.source_text ELSE downloads.source_text END,
         file_size = COALESCE(excluded.file_size, downloads.file_size),
         download_count = downloads.download_count + 1,
         last_downloaded_at = excluded.last_downloaded_at`
    )
    .bind(
      params.videoId,
      params.title,
      trimmedSource,
      params.fileSize,
      params.nowIso,
      params.nowIso
    )
    .run();
}

export async function markCacheStored(
  db: D1Database,
  params: {
    videoId: string;
    r2Key: string;
    fileSize: number | null;
    cachedAt: string;
    expiresAt: string;
  }
): Promise<void> {
  await db
    .prepare(
      `UPDATE downloads
       SET r2_key = ?,
           file_size = COALESCE(?, file_size),
           cached_at = ?,
           expires_at = ?
       WHERE video_id = ?`
    )
    .bind(params.r2Key, params.fileSize, params.cachedAt, params.expiresAt, params.videoId)
    .run();
}

export async function clearCacheMetadata(db: D1Database, videoId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE downloads
       SET r2_key = NULL,
           cached_at = NULL,
           expires_at = NULL
       WHERE video_id = ?`
    )
    .bind(videoId)
    .run();
}

export async function deleteDownloadRecord(db: D1Database, videoId: string): Promise<DownloadRow | null> {
  const existing = await getDownloadRecord(db, videoId);
  if (!existing) {
    return null;
  }
  await db.prepare('DELETE FROM downloads WHERE video_id = ?').bind(videoId).run();
  return existing;
}

export async function listExpiredCachedRecords(
  db: D1Database,
  nowIso: string,
  limit = 100
): Promise<Array<{ video_id: string; r2_key: string }>> {
  const result = await db
    .prepare(
      `SELECT video_id, r2_key FROM downloads
       WHERE r2_key IS NOT NULL AND expires_at IS NOT NULL AND expires_at <= ?
       LIMIT ?`
    )
    .bind(nowIso, limit)
    .all<{ video_id: string; r2_key: string }>();
  return result.results ?? [];
}
