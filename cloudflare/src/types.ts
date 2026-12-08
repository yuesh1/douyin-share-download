export interface Env {
  DB: D1Database;
  VIDEO_CACHE: R2Bucket;
  ORIGIN_URL: string;
  ORIGIN_TOKEN?: string;
  APP_PASSWORD?: string;
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;
  CACHE_TTL_HOURS?: string;
  MAX_CACHE_MB?: string;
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
