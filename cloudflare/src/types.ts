export interface Env {
  DB: D1Database;
  VIDEO_CACHE: R2Bucket;
  ORIGIN_URL: string;
  ORIGIN_TOKEN?: string;
  API_TOKEN?: string;
  APP_PASSWORD?: string;
  ALLOW_PUBLIC_WEB?: string;
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;
  CACHE_TTL_HOURS?: string;
  MAX_CACHE_MB?: string;
}

export type TaskStatus = 'pending' | 'processing' | 'completed' | 'failed';
export type WebhookStatus = 'delivered' | 'failed';

export interface TaskRow {
  task_id: string;
  status: TaskStatus;
  source_text: string;
  video_id: string | null;
  title: string | null;
  file_size: number | null;
  cached: number;
  expires_at: string | null;
  error: string | null;
  error_status: number | null;
  webhook_url: string | null;
  webhook_status: WebhookStatus | null;
  webhook_http_status: number | null;
  webhook_error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface TaskResponse {
  taskId: string;
  status: TaskStatus;
  statusUrl: string;
  videoId: string | null;
  title: string | null;
  fileSize: number | null;
  cached: boolean;
  downloadUrl: string | null;
  expiresAt: string | null;
  error: string | null;
  errorStatus: number | null;
  webhook: {
    url: string;
    status: WebhookStatus | null;
    httpStatus: number | null;
    error: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface DownloadRow {
  video_id: string;
  title: string;
  source_text: string;
  file_size: number | null;
  r2_key: string | null;
  cached_at: string | null;
  expires_at: string | null;
  download_count: number;
  created_at: string;
  last_downloaded_at: string;
}

export interface HistoryItem {
  videoId: string;
  title: string;
  fileSize: number | null;
  cached: boolean;
  cachedAt: string | null;
  expiresAt: string | null;
  downloadCount: number;
  createdAt: string;
  lastDownloadedAt: string;
  downloadUrl: string;
}

export class AppError extends Error {
  readonly status: number;

  constructor(message: string, status = 422) {
    super(message);
    this.name = 'AppError';
    this.status = status;
  }
}

export function getCacheTtlHours(env: Env): number {
  const parsed = Number(env.CACHE_TTL_HOURS);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return 24;
}

export function getMaxCacheBytes(env: Env): number {
  const parsed = Number(env.MAX_CACHE_MB);
  const mb = Number.isFinite(parsed) && parsed > 0 ? parsed : 100;
  return Math.floor(mb * 1024 * 1024);
}
