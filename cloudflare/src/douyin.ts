import { AppError, type Env } from './types';

const VIDEO_ID_RE = /^[0-9]{10,22}$/;
const VIDEO_PATH_RE = /^\/(?:share\/)?video\/([0-9]{10,22})\/?$/;
const URL_RE = /https?:\/\/[^\s<>"\u3000-\u303f\uff00-\uffef\u3400-\u9fff]+/gi;
const SHORT_PATH_RE = /^\/[A-Za-z0-9_-]{3,80}\/?$/;
const PAGE_HOSTS = new Set(['www.douyin.com', 'douyin.com', 'www.iesdouyin.com']);
const TRAILING_PUNCT_RE = /[.,;:!?)'】》]+$/;

export function isValidVideoId(value: string): boolean {
  return VIDEO_ID_RE.test(value);
}

export function sanitizeTitle(raw: string): string {
  return raw
    .replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '')
    .trim()
    .slice(0, 60);
}

export function buildContentDisposition(videoId: string, rawTitle: string): string {
  const title = sanitizeTitle(rawTitle);
  const filename = `${title || '抖音视频'}-${videoId}.mp4`;
  const encoded = encodeURIComponent(filename);
  return `attachment; filename="douyin-${videoId}.mp4"; filename*=UTF-8''${encoded}`;
}

export function getOriginBaseUrl(env: Env): string {
  const raw = (env.ORIGIN_URL || '').trim().replace(/\/+$/, '');
  if (!raw) {
    throw new AppError('服务尚未配置 ORIGIN_URL 回源地址。', 503);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError('ORIGIN_URL 配置格式不正确。', 500);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AppError('ORIGIN_URL 必须使用 http 或 https 协议。', 500);
  }
  return raw;
}

export function buildOriginHeaders(env: Env, extra: Record<string, string> = {}): Headers {
  const headers = new Headers(extra);
  headers.set('Accept', 'application/json');
  const originToken = (env.ORIGIN_TOKEN || '').trim();
  if (originToken) {
    headers.set('X-Origin-Token', originToken);
  }
  const cfClientId = (env.CF_ACCESS_CLIENT_ID || '').trim();
  const cfClientSecret = (env.CF_ACCESS_CLIENT_SECRET || '').trim();
  if (cfClientId && cfClientSecret) {
    headers.set('CF-Access-Client-Id', cfClientId);
    headers.set('CF-Access-Client-Secret', cfClientSecret);
  }
  return headers;
}

export function extractDirectVideoId(text: string): { videoId?: string; shortUrl?: string } {
  const trimmed = text.trim();
  if (isValidVideoId(trimmed)) {
    return { videoId: trimmed };
  }

  let firstShortUrl: string | undefined;
  const matches = text.match(URL_RE) ?? [];
  for (const candidate of matches) {
    const cleaned = candidate.replace(TRAILING_PUNCT_RE, '');
    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      continue;
    }
    const host = parsed.hostname.toLowerCase();
    if (PAGE_HOSTS.has(host)) {
      const match = VIDEO_PATH_RE.exec(parsed.pathname);
      if (match) {
        return { videoId: match[1] };
      }
    }
    if (host === 'v.douyin.com' && SHORT_PATH_RE.test(parsed.pathname) && !firstShortUrl) {
      firstShortUrl = `https://v.douyin.com${parsed.pathname}`;
    }
  }

  return { shortUrl: firstShortUrl };
}

async function resolveShortLinkDirectly(shortUrl: string, fetcher: typeof fetch): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetcher(shortUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });
    const location = resp.headers.get('Location');
    if (resp.status < 300 || resp.status >= 400 || !location) {
      return null;
    }
    const resolved = new URL(location, shortUrl);
    if (!PAGE_HOSTS.has(resolved.hostname.toLowerCase())) {
      return null;
    }
    const match = VIDEO_PATH_RE.exec(resolved.pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveViaOrigin(text: string, env: Env, fetcher: typeof fetch): Promise<string> {
  const originBase = getOriginBaseUrl(env);
  const resp = await fetcher(`${originBase}/api/resolve`, {
    method: 'POST',
    headers: buildOriginHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ text }),
  });

  if (!resp.ok) {
    const message = await extractOriginErrorMessage(resp, '这条抖音短链没有跳转到作品，请重新复制分享链接。');
    throw new AppError(message, resp.status >= 400 && resp.status < 600 ? resp.status : 502);
  }

  const data = (await resp.json().catch(() => null)) as { video_id?: unknown } | null;
  if (!data || typeof data.video_id !== 'string' || !isValidVideoId(data.video_id)) {
    throw new AppError('回源服务未返回有效的作品 ID。', 502);
  }
  return data.video_id;
}

export async function extractOriginErrorMessage(resp: Response, fallback: string): Promise<string> {
  const contentType = resp.headers.get('Content-Type') || '';
  if (contentType.includes('application/json')) {
    const body = (await resp.json().catch(() => null)) as { error?: unknown } | null;
    if (body && typeof body.error === 'string' && body.error.trim()) {
      return body.error.trim();
    }
  }
  return fallback;
}

/**
 * Resolves a Douyin video ID from pasted share copy, direct link, or short link.
 * Checks direct URLs locally first, tries resolving v.douyin.com directly, and
 * falls back to the self-hosted origin's lightweight /api/resolve endpoint if needed.
 */
export async function resolveVideoId(
  text: string,
  env: Env,
  fetcher: typeof fetch = fetch
): Promise<string> {
  const { videoId, shortUrl } = extractDirectVideoId(text);
  if (videoId) {
    return videoId;
  }
  if (!shortUrl) {
    throw new AppError('请粘贴抖音视频分享文案、短链接或视频页面地址。', 400);
  }

  const direct = await resolveShortLinkDirectly(shortUrl, fetcher);
  if (direct) {
    return direct;
  }

  return resolveViaOrigin(shortUrl, env, fetcher);
}

export function extractTitleFromOriginHeaders(headers: Headers): string {
  const encodedTitle = headers.get('X-Video-Title');
  if (encodedTitle) {
    try {
      return sanitizeTitle(decodeURIComponent(encodedTitle));
    } catch {
      // Fall through to Content-Disposition parsing.
    }
  }

  const disposition = headers.get('Content-Disposition') || '';
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8Match) {
    try {
      const decoded = decodeURIComponent(utf8Match[1]);
      return sanitizeTitle(decoded.replace(/-[0-9]{10,22}\.mp4$/i, ''));
    } catch {
      return '';
    }
  }
  return '';
}
