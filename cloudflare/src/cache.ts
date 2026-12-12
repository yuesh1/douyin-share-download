import {
  clearCacheMetadata,
  getDownloadRecord,
  listExpiredCachedRecords,
  markCacheStored,
  recordDownloadEvent,
} from './db';
import {
  buildContentDisposition,
  buildOriginHeaders,
  extractOriginErrorMessage,
  extractTitleFromOriginHeaders,
  getOriginBaseUrl,
} from './douyin';
import {
  AppError,
  getCacheTtlHours,
  getMaxCacheBytes,
  type DownloadRow,
  type Env,
} from './types';

export function r2KeyForVideo(videoId: string): string {
  return `videos/${videoId}.mp4`;
}

function isInitialRangeRequest(rangeHeader: string | null): boolean {
  if (!rangeHeader) {
    return true;
  }
  return /^bytes=0-/i.test(rangeHeader.trim());
}

function parseContentLength(headerValue: string | null): number | null {
  if (!headerValue || !/^\d+$/.test(headerValue.trim())) {
    return null;
  }
  const value = Number(headerValue.trim());
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function getExpiryMs(object: R2Object, record: DownloadRow | null): number | null {
  const raw = object.customMetadata?.expiresAt || record?.expires_at || null;
  if (!raw) {
    return null;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface PreparedVideoResult {
  videoId: string;
  title: string;
  fileSize: number | null;
  cached: boolean;
  expiresAt: string | null;
}

export async function findValidCachedVideo(
  env: Env,
  videoId: string,
  nowMs = Date.now()
): Promise<PreparedVideoResult | null> {
  const r2Key = r2KeyForVideo(videoId);
  const [object, record] = await Promise.all([
    env.VIDEO_CACHE.head(r2Key),
    getDownloadRecord(env.DB, videoId),
  ]);

  if (!object) {
    if (record?.r2_key) {
      await clearCacheMetadata(env.DB, videoId).catch(() => {});
    }
    return null;
  }

  const expiryMs = getExpiryMs(object, record);
  if (expiryMs !== null && expiryMs <= nowMs) {
    await Promise.all([
      env.VIDEO_CACHE.delete(r2Key),
      clearCacheMetadata(env.DB, videoId),
    ]).catch(() => {});
    return null;
  }

  return {
    videoId,
    title: record?.title || object.customMetadata?.title || '抖音视频',
    fileSize: object.size,
    cached: true,
    expiresAt: expiryMs !== null ? new Date(expiryMs).toISOString() : (record?.expires_at ?? null),
  };
}

export async function prepareVideoForTask(
  env: Env,
  params: {
    videoId: string;
    sourceText: string;
    forceRefresh?: boolean;
    fetcher?: typeof fetch;
    nowMs?: number;
  }
): Promise<PreparedVideoResult> {
  const fetcher = params.fetcher ?? fetch;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!params.forceRefresh) {
    const hit = await findValidCachedVideo(env, params.videoId, nowMs);
    if (hit) {
      return hit;
    }
  }

  const originBase = getOriginBaseUrl(env);
  const formBody = new URLSearchParams({
    text: `https://www.douyin.com/video/${params.videoId}`,
  });

  let originResp: Response;
  try {
    originResp = await fetcher(`${originBase}/download`, {
      method: 'POST',
      headers: buildOriginHeaders(env, {
        'Content-Type': 'application/x-www-form-urlencoded',
      }),
      body: formBody.toString(),
    });
  } catch {
    throw new AppError('无法连接到自托管解析节点，请检查隧道或服务状态。', 502);
  }

  if (!originResp.ok) {
    const message = await extractOriginErrorMessage(
      originResp,
      '暂时无法从自托管解析节点获取视频，请稍后再试。'
    );
    throw new AppError(message, originResp.status >= 400 && originResp.status < 600 ? originResp.status : 502);
  }

  if (!originResp.body) {
    throw new AppError('自托管解析节点未返回视频流。', 502);
  }

  const title = extractTitleFromOriginHeaders(originResp.headers) || '抖音视频';
  const contentLength = parseContentLength(originResp.headers.get('Content-Length'));

  await recordDownloadEvent(env.DB, {
    videoId: params.videoId,
    title,
    sourceText: params.sourceText,
    fileSize: contentLength,
    nowIso,
  });

  const maxCacheBytes = getMaxCacheBytes(env);
  const canCache = contentLength !== null && contentLength > 0 && contentLength <= maxCacheBytes;

  if (!canCache) {
    await originResp.body.cancel().catch(() => {});
    return {
      videoId: params.videoId,
      title,
      fileSize: contentLength,
      cached: false,
      expiresAt: null,
    };
  }

  const ttlHours = getCacheTtlHours(env);
  const expiresAt = new Date(nowMs + ttlHours * 3600 * 1000).toISOString();
  const r2Key = r2KeyForVideo(params.videoId);

  await storeStreamInR2(env, {
    videoId: params.videoId,
    title,
    r2Key,
    contentLength,
    stream: originResp.body,
    nowIso,
    expiresAt,
  });

  return {
    videoId: params.videoId,
    title,
    fileSize: contentLength,
    cached: true,
    expiresAt,
  };
}

function buildRangeHeaders(
  object: R2ObjectBody,
  headers: Headers,
  hasRangeRequest: boolean
): number {
  headers.set('Accept-Ranges', 'bytes');

  const range = object.range;
  if (hasRangeRequest && range) {
    let offset = 0;
    let length = object.size;
    if ('offset' in range && typeof range.offset === 'number') {
      offset = range.offset;
      length = typeof range.length === 'number' ? range.length : object.size - offset;
    } else if ('suffix' in range && typeof range.suffix === 'number') {
      length = Math.min(range.suffix, object.size);
      offset = object.size - length;
    }
    const end = Math.max(offset, offset + length - 1);
    headers.set('Content-Range', `bytes ${offset}-${end}/${object.size}`);
    headers.set('Content-Length', String(length));
    return 206;
  }

  headers.set('Content-Length', String(object.size));
  return 200;
}

export async function tryServeCachedVideo(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  params: {
    videoId: string;
    sourceText?: string;
    nowMs?: number;
  }
): Promise<Response | null> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const r2Key = r2KeyForVideo(params.videoId);
  const record = await getDownloadRecord(env.DB, params.videoId);

  const rangeHeader = request.method === 'GET' ? request.headers.get('Range') : null;
  const object = rangeHeader
    ? await env.VIDEO_CACHE.get(r2Key, { range: request.headers })
    : await env.VIDEO_CACHE.get(r2Key);

  if (!object) {
    if (record?.r2_key) {
      ctx.waitUntil(clearCacheMetadata(env.DB, params.videoId));
    }
    return null;
  }

  const expiryMs = getExpiryMs(object, record);
  if (expiryMs !== null && expiryMs <= nowMs) {
    ctx.waitUntil(
      Promise.all([
        env.VIDEO_CACHE.delete(r2Key),
        clearCacheMetadata(env.DB, params.videoId),
      ]).catch((err) => console.error('Failed to purge expired cache object:', err))
    );
    return null;
  }

  const title = record?.title || object.customMetadata?.title || '抖音视频';

  if (isInitialRangeRequest(rangeHeader)) {
    ctx.waitUntil(
      recordDownloadEvent(env.DB, {
        videoId: params.videoId,
        title,
        sourceText: params.sourceText ?? '',
        fileSize: object.size,
        nowIso,
      }).catch((err) => console.error('Failed to update download count on cache hit:', err))
    );
  }

  const headers = new Headers();
  headers.set('Content-Type', object.httpMetadata?.contentType || 'video/mp4');
  headers.set('Content-Disposition', buildContentDisposition(params.videoId, title));
  headers.set('X-Cache', 'HIT');
  headers.set('X-Video-Id', params.videoId);
  headers.set('X-Video-Title', encodeURIComponent(title));
  headers.set('Cache-Control', 'private, no-store');

  const status = buildRangeHeaders(object, headers, Boolean(rangeHeader));
  return new Response(object.body, { status, headers });
}

async function storeStreamInR2(
  env: Env,
  params: {
    videoId: string;
    title: string;
    r2Key: string;
    contentLength: number;
    stream: ReadableStream<Uint8Array>;
    nowIso: string;
    expiresAt: string;
  }
): Promise<void> {
  let bodyForR2: ReadableStream<Uint8Array> | ArrayBuffer = params.stream;

  if (typeof FixedLengthStream === 'function') {
    const fixed = new FixedLengthStream(params.contentLength);
    // Pipe asynchronously; R2.put consumes fixed.readable.
    const pipePromise = params.stream.pipeTo(fixed.writable);
    await Promise.all([
      env.VIDEO_CACHE.put(params.r2Key, fixed.readable, {
        httpMetadata: { contentType: 'video/mp4' },
        customMetadata: {
          videoId: params.videoId,
          title: params.title,
          cachedAt: params.nowIso,
          expiresAt: params.expiresAt,
        },
      }),
      pipePromise,
    ]);
  } else {
    // Fallback for non-Workers unit test runtimes where FixedLengthStream is unavailable.
    await env.VIDEO_CACHE.put(params.r2Key, bodyForR2, {
      httpMetadata: { contentType: 'video/mp4' },
      customMetadata: {
        videoId: params.videoId,
        title: params.title,
        cachedAt: params.nowIso,
        expiresAt: params.expiresAt,
      },
    });
  }

  await markCacheStored(env.DB, {
    videoId: params.videoId,
    r2Key: params.r2Key,
    fileSize: params.contentLength,
    cachedAt: params.nowIso,
    expiresAt: params.expiresAt,
  });
}

export async function fetchFromOriginAndCache(
  env: Env,
  ctx: ExecutionContext,
  params: {
    videoId: string;
    sourceText: string;
    fetcher?: typeof fetch;
    nowMs?: number;
  }
): Promise<Response> {
  const fetcher = params.fetcher ?? fetch;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const originBase = getOriginBaseUrl(env);

  const formBody = new URLSearchParams({
    text: `https://www.douyin.com/video/${params.videoId}`,
  });

  let originResp: Response;
  try {
    originResp = await fetcher(`${originBase}/download`, {
      method: 'POST',
      headers: buildOriginHeaders(env, {
        'Content-Type': 'application/x-www-form-urlencoded',
      }),
      body: formBody.toString(),
    });
  } catch {
    throw new AppError('无法连接到自托管解析节点，请检查隧道或服务状态。', 502);
  }

  if (!originResp.ok) {
    const message = await extractOriginErrorMessage(
      originResp,
      '暂时无法从自托管解析节点获取视频，请稍后再试。'
    );
    throw new AppError(message, originResp.status >= 400 && originResp.status < 600 ? originResp.status : 502);
  }

  if (!originResp.body) {
    throw new AppError('自托管解析节点未返回视频流。', 502);
  }

  const title = extractTitleFromOriginHeaders(originResp.headers) || '抖音视频';
  const contentLength = parseContentLength(originResp.headers.get('Content-Length'));

  await recordDownloadEvent(env.DB, {
    videoId: params.videoId,
    title,
    sourceText: params.sourceText,
    fileSize: contentLength,
    nowIso,
  });

  const maxCacheBytes = getMaxCacheBytes(env);
  const canCache = contentLength !== null && contentLength > 0 && contentLength <= maxCacheBytes;

  const headers = new Headers();
  headers.set('Content-Type', 'video/mp4');
  headers.set('Content-Disposition', buildContentDisposition(params.videoId, title));
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Video-Id', params.videoId);
  headers.set('X-Video-Title', encodeURIComponent(title));
  if (contentLength !== null) {
    headers.set('Content-Length', String(contentLength));
  }

  if (!canCache) {
    headers.set('X-Cache', 'BYPASS');
    return new Response(originResp.body, { status: 200, headers });
  }

  const [clientStream, cacheStream] = originResp.body.tee();
  const ttlHours = getCacheTtlHours(env);
  const expiresAt = new Date(nowMs + ttlHours * 3600 * 1000).toISOString();
  const r2Key = r2KeyForVideo(params.videoId);

  ctx.waitUntil(
    storeStreamInR2(env, {
      videoId: params.videoId,
      title,
      r2Key,
      contentLength,
      stream: cacheStream,
      nowIso,
      expiresAt,
    }).catch((err) => {
      console.error(`Failed to cache video ${params.videoId} in R2:`, err);
    })
  );

  headers.set('X-Cache', 'MISS');
  return new Response(clientStream, { status: 200, headers });
}

export async function cleanupExpiredCache(
  env: Env,
  nowMs = Date.now(),
  maxBatches = 20
): Promise<{ deletedCount: number }> {
  const nowIso = new Date(nowMs).toISOString();
  let deletedCount = 0;

  for (let batch = 0; batch < maxBatches; batch += 1) {
    const expired = await listExpiredCachedRecords(env.DB, nowIso, 100);
    if (expired.length === 0) {
      break;
    }

    const keys = expired.map((item) => item.r2_key);
    await env.VIDEO_CACHE.delete(keys);

    for (const item of expired) {
      await clearCacheMetadata(env.DB, item.video_id);
      deletedCount += 1;
    }

    if (expired.length < 100) {
      break;
    }
  }

  return { deletedCount };
}
