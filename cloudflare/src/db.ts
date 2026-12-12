import type { DownloadRow, HistoryItem, TaskResponse, TaskRow, TaskStatus, WebhookStatus } from './types';

export function rowToTaskResponse(row: TaskRow, baseUrl: string): TaskResponse {
  const origin = baseUrl.replace(/\/+$/, '');
  const isCompleted = row.status === 'completed' && Boolean(row.video_id);
  return {
    taskId: row.task_id,
    status: row.status,
    statusUrl: `${origin}/api/v1/tasks/${encodeURIComponent(row.task_id)}`,
    videoId: row.video_id,
    title: row.title,
    fileSize: row.file_size,
    cached: Boolean(row.cached),
    downloadUrl: isCompleted ? `${origin}/videos/${encodeURIComponent(row.video_id!)}` : null,
    expiresAt: row.expires_at,
    error: row.error,
    errorStatus: row.error_status,
    webhook: row.webhook_url
      ? {
          url: row.webhook_url,
          status: row.webhook_status,
          httpStatus: row.webhook_http_status,
          error: row.webhook_error,
        }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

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

export async function createTaskRecord(
  db: D1Database,
  params: {
    taskId: string;
    status: TaskStatus;
    sourceText: string;
    videoId: string | null;
    title?: string | null;
    fileSize?: number | null;
    cached?: boolean;
    expiresAt?: string | null;
    webhookUrl: string | null;
    nowIso: string;
    completedAt?: string | null;
  }
): Promise<TaskRow> {
  const row: TaskRow = {
    task_id: params.taskId,
    status: params.status,
    source_text: params.sourceText.trim().slice(0, 500),
    video_id: params.videoId,
    title: params.title ?? null,
    file_size: params.fileSize ?? null,
    cached: params.cached ? 1 : 0,
    expires_at: params.expiresAt ?? null,
    error: null,
    error_status: null,
    webhook_url: params.webhookUrl,
    webhook_status: null,
    webhook_http_status: null,
    webhook_error: null,
    created_at: params.nowIso,
    updated_at: params.nowIso,
    completed_at: params.completedAt ?? null,
  };

  await db
    .prepare(
      `INSERT INTO tasks (
         task_id, status, source_text, video_id, title, file_size,
         cached, expires_at, error, error_status, webhook_url,
         webhook_status, webhook_http_status, webhook_error,
         created_at, updated_at, completed_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      row.task_id,
      row.status,
      row.source_text,
      row.video_id,
      row.title,
      row.file_size,
      row.cached,
      row.expires_at,
      row.error,
      row.error_status,
      row.webhook_url,
      row.webhook_status,
      row.webhook_http_status,
      row.webhook_error,
      row.created_at,
      row.updated_at,
      row.completed_at
    )
    .run();

  return row;
}

export async function getTaskRecord(db: D1Database, taskId: string): Promise<TaskRow | null> {
  const row = await db
    .prepare('SELECT * FROM tasks WHERE task_id = ?')
    .bind(taskId)
    .first<TaskRow>();
  return row ?? null;
}

export async function listTasks(
  db: D1Database,
  params: { limit?: number; offset?: number; status?: TaskStatus | null } = {}
): Promise<TaskRow[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(params.limit ?? 20), 1), 100);
  const safeOffset = Math.max(Math.trunc(params.offset ?? 0), 0);

  if (params.status) {
    const result = await db
      .prepare(
        `SELECT * FROM tasks
         WHERE status = ?
         ORDER BY created_at DESC
         LIMIT ? OFFSET ?`
      )
      .bind(params.status, safeLimit, safeOffset)
      .all<TaskRow>();
    return result.results ?? [];
  }

  const result = await db
    .prepare(
      `SELECT * FROM tasks
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`
    )
    .bind(safeLimit, safeOffset)
    .all<TaskRow>();
  return result.results ?? [];
}

export async function markTaskProcessing(
  db: D1Database,
  params: { taskId: string; videoId?: string | null; nowIso: string }
): Promise<void> {
  await db
    .prepare(
      `UPDATE tasks
       SET status = 'processing',
           video_id = COALESCE(?, video_id),
           updated_at = ?
       WHERE task_id = ?`
    )
    .bind(params.videoId ?? null, params.nowIso, params.taskId)
    .run();
}

export async function markTaskCompleted(
  db: D1Database,
  params: {
    taskId: string;
    videoId: string;
    title: string;
    fileSize: number | null;
    cached: boolean;
    expiresAt: string | null;
    nowIso: string;
  }
): Promise<void> {
  await db
    .prepare(
      `UPDATE tasks
       SET status = 'completed',
           video_id = ?,
           title = ?,
           file_size = ?,
           cached = ?,
           expires_at = ?,
           error = NULL,
           error_status = NULL,
           updated_at = ?,
           completed_at = ?
       WHERE task_id = ?`
    )
    .bind(
      params.videoId,
      params.title,
      params.fileSize,
      params.cached ? 1 : 0,
      params.expiresAt,
      params.nowIso,
      params.nowIso,
      params.taskId
    )
    .run();
}

export async function markTaskFailed(
  db: D1Database,
  params: {
    taskId: string;
    videoId?: string | null;
    error: string;
    errorStatus: number;
    nowIso: string;
  }
): Promise<void> {
  await db
    .prepare(
      `UPDATE tasks
       SET status = 'failed',
           video_id = COALESCE(?, video_id),
           error = ?,
           error_status = ?,
           updated_at = ?,
           completed_at = ?
       WHERE task_id = ?`
    )
    .bind(
      params.videoId ?? null,
      params.error.slice(0, 500),
      params.errorStatus,
      params.nowIso,
      params.nowIso,
      params.taskId
    )
    .run();
}

export async function updateTaskWebhookResult(
  db: D1Database,
  params: {
    taskId: string;
    status: WebhookStatus;
    httpStatus: number | null;
    error: string | null;
    nowIso: string;
  }
): Promise<void> {
  await db
    .prepare(
      `UPDATE tasks
       SET webhook_status = ?,
           webhook_http_status = ?,
           webhook_error = ?,
           updated_at = ?
       WHERE task_id = ?`
    )
    .bind(
      params.status,
      params.httpStatus,
      params.error ? params.error.slice(0, 300) : null,
      params.nowIso,
      params.taskId
    )
    .run();
}
