import { describe, expect, it } from 'vitest';
import {
  buildSessionSetCookie,
  createSessionToken,
  sanitizeNextPath,
  verifyPassword,
  verifySessionToken,
} from '../src/auth';
import { cleanupExpiredCache } from '../src/cache';
import { buildContentDisposition, extractDirectVideoId, resolveVideoId } from '../src/douyin';
import { handleRequest } from '../src/index';
import type { DownloadRow, Env } from '../src/types';

class MockD1Database {
  rows = new Map<string, DownloadRow>();

  prepare(sql: string) {
    const db = this;
    let bound: unknown[] = [];

    const stmt = {
      bind(...args: unknown[]) {
        bound = args;
        return stmt;
      },
      async first<T>() {
        if (sql.includes('WHERE video_id = ?')) {
          const row = db.rows.get(String(bound[0]));
          return (row ? { ...row } : null) as T | null;
        }
        throw new Error(`Unhandled first SQL: ${sql}`);
      },
      async all<T>() {
        if (sql.includes('ORDER BY last_downloaded_at DESC')) {
          const limit = Number(bound[0]);
          const offset = Number(bound[1]);
          const results = [...db.rows.values()]
            .sort((a, b) => b.last_downloaded_at.localeCompare(a.last_downloaded_at))
            .slice(offset, offset + limit)
            .map((r) => ({ ...r }));
          return { results: results as T[] };
        }
        if (sql.includes('WHERE r2_key IS NOT NULL AND expires_at IS NOT NULL AND expires_at <= ?')) {
          const nowIso = String(bound[0]);
          const limit = Number(bound[1]);
          const results = [...db.rows.values()]
            .filter((r) => r.r2_key !== null && r.expires_at !== null && r.expires_at <= nowIso)
            .slice(0, limit)
            .map((r) => ({ video_id: r.video_id, r2_key: r.r2_key }));
          return { results: results as T[] };
        }
        throw new Error(`Unhandled all SQL: ${sql}`);
      },
      async run() {
        if (sql.startsWith('INSERT INTO downloads')) {
          const [videoId, title, sourceText, fileSize, createdAt, lastDownloadedAt] = bound as [
            string,
            string,
            string,
            number | null,
            string,
            string,
          ];
          const existing = db.rows.get(videoId);
          if (existing) {
            existing.title = title || existing.title;
            existing.source_text = sourceText || existing.source_text;
            existing.file_size = fileSize ?? existing.file_size;
            existing.download_count += 1;
            existing.last_downloaded_at = lastDownloadedAt;
          } else {
            db.rows.set(videoId, {
              video_id: videoId,
              title,
              source_text: sourceText,
              file_size: fileSize,
              r2_key: null,
              cached_at: null,
              expires_at: null,
              download_count: 1,
              created_at: createdAt,
              last_downloaded_at: lastDownloadedAt,
            });
          }
          return { success: true };
        }
        if (sql.includes('SET r2_key = ?')) {
          const [r2Key, fileSize, cachedAt, expiresAt, videoId] = bound as [
            string,
            number | null,
            string,
            string,
            string,
          ];
          const row = db.rows.get(videoId);
          if (row) {
            row.r2_key = r2Key;
            row.file_size = fileSize ?? row.file_size;
            row.cached_at = cachedAt;
            row.expires_at = expiresAt;
          }
          return { success: true };
        }
        if (sql.includes('SET r2_key = NULL')) {
          const videoId = String(bound[0]);
          const row = db.rows.get(videoId);
          if (row) {
            row.r2_key = null;
            row.cached_at = null;
            row.expires_at = null;
          }
          return { success: true };
        }
        if (sql.startsWith('DELETE FROM downloads')) {
          db.rows.delete(String(bound[0]));
          return { success: true };
        }
        throw new Error(`Unhandled run SQL: ${sql}`);
      },
    };
    return stmt;
  }
}

interface StoredR2Entry {
  bytes: Uint8Array;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
}

class MockR2Bucket {
  objects = new Map<string, StoredR2Entry>();

  async get(key: string, options?: { range?: Headers | R2Range }) {
    const entry = this.objects.get(key);
    if (!entry) {
      return null;
    }

    let slice = entry.bytes;
    let rangeMeta: { offset: number; length: number } | undefined;

    if (options?.range instanceof Headers) {
      const raw = options.range.get('Range');
      const match = raw ? /^bytes=(\d+)-(\d*)$/i.exec(raw.trim()) : null;
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), entry.bytes.length - 1) : entry.bytes.length - 1;
        slice = entry.bytes.slice(start, end + 1);
        rangeMeta = { offset: start, length: slice.length };
      }
    }

    return {
      key,
      size: entry.bytes.length,
      httpMetadata: entry.httpMetadata,
      customMetadata: entry.customMetadata,
      range: rangeMeta,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(slice);
          controller.close();
        },
      }),
    };
  }

  async put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string,
    options?: { httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string> }
  ) {
    let bytes: Uint8Array;
    if (value instanceof ReadableStream) {
      const reader = value.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        chunks.push(chunk);
        total += chunk.length;
      }
      bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
    } else if (value instanceof Uint8Array) {
      bytes = value;
    } else if (value instanceof ArrayBuffer) {
      bytes = new Uint8Array(value);
    } else {
      bytes = new TextEncoder().encode(value);
    }

    this.objects.set(key, {
      bytes,
      httpMetadata: options?.httpMetadata,
      customMetadata: options?.customMetadata,
    });
    return { key, size: bytes.length };
  }

  async delete(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      this.objects.delete(key);
    }
  }
}

function createMockCtx() {
  const tasks: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      tasks.push(promise);
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    flush: async () => {
      await Promise.all(tasks);
      tasks.length = 0;
    },
  };
}

function createTestEnv(overrides: Partial<Env> = {}) {
  const db = new MockD1Database();
  const r2 = new MockR2Bucket();
  const env: Env = {
    DB: db as unknown as D1Database,
    VIDEO_CACHE: r2 as unknown as R2Bucket,
    ORIGIN_URL: 'https://origin.example.com',
    ORIGIN_TOKEN: 'origin-secret',
    CACHE_TTL_HOURS: '24',
    MAX_CACHE_MB: '100',
    ...overrides,
  };
  return { env, db, r2 };
}

describe('douyin helpers', () => {
  it('extracts direct video IDs and short links from share text', () => {
    expect(
      extractDirectVideoId('7.42 复制打开抖音 https://www.douyin.com/video/7401234567890123456 查看')
    ).toEqual({ videoId: '7401234567890123456' });

    expect(extractDirectVideoId('看看这个 https://v.douyin.com/iRNBho6u/ 很好玩')).toEqual({
      shortUrl: 'https://v.douyin.com/iRNBho6u/',
    });
  });

  it('falls back to origin /api/resolve when direct short-link fetch fails', async () => {
    const { env } = createTestEnv();
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push(url);
      if (url.startsWith('https://v.douyin.com/')) {
        return new Response('blocked', { status: 403 });
      }
      expect(url).toBe('https://origin.example.com/api/resolve');
      expect(new Headers(init?.headers).get('X-Origin-Token')).toBe('origin-secret');
      return new Response(JSON.stringify({ video_id: '7401234567890123456' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const id = await resolveVideoId('https://v.douyin.com/abc1234/', env, mockFetch);
    expect(id).toBe('7401234567890123456');
    expect(calls).toEqual([
      'https://v.douyin.com/abc1234/',
      'https://origin.example.com/api/resolve',
    ]);
  });

  it('builds sanitized UTF-8 Content-Disposition header', () => {
    const header = buildContentDisposition('7401234567890123456', '测试/视频:标题');
    expect(header).toContain('filename="douyin-7401234567890123456.mp4"');
    expect(header).toContain(encodeURIComponent('测试视频标题-7401234567890123456.mp4'));
  });
});

describe('optional password authentication', () => {
  it('signs, verifies, and rejects tampered or expired session tokens', async () => {
    const now = 1_800_000_000_000;
    const token = await createSessionToken('my-pass', now);
    expect(await verifySessionToken(token, 'my-pass', now + 1000)).toBe(true);
    expect(await verifySessionToken(token, 'wrong-pass', now + 1000)).toBe(false);
    expect(await verifySessionToken(token + 'x', 'my-pass', now + 1000)).toBe(false);
    expect(await verifySessionToken(token, 'my-pass', now + 31 * 24 * 3600 * 1000)).toBe(false);
    expect(await verifyPassword('my-pass', 'my-pass')).toBe(true);
    expect(await verifyPassword('my-pass', 'other')).toBe(false);
    expect(sanitizeNextPath('//evil.com')).toBe('/');
    expect(sanitizeNextPath('/videos/123')).toBe('/videos/123');
  });

  it('gates routes when APP_PASSWORD is set and accepts valid login', async () => {
    const { env } = createTestEnv({ APP_PASSWORD: 'secret-passcode' });
    const { ctx } = createMockCtx();

    const unauthHome = await handleRequest(new Request('https://dl.example.com/'), env, ctx);
    expect(unauthHome.status).toBe(302);
    expect(unauthHome.headers.get('Location')).toContain('/login');

    const unauthApi = await handleRequest(new Request('https://dl.example.com/api/history'), env, ctx);
    expect(unauthApi.status).toBe(401);

    const loginForm = new URLSearchParams({ password: 'secret-passcode', next: '/' });
    const loginResp = await handleRequest(
      new Request('https://dl.example.com/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: loginForm.toString(),
      }),
      env,
      ctx
    );
    expect(loginResp.status).toBe(302);
    const setCookie = loginResp.headers.get('Set-Cookie');
    expect(setCookie).toContain('dsd_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');

    const cookiePair = setCookie!.split(';')[0];
    const authedHome = await handleRequest(
      new Request('https://dl.example.com/', { headers: { Cookie: cookiePair } }),
      env,
      ctx
    );
    expect(authedHome.status).toBe(200);
    expect(await authedHome.text()).toContain('退出登录');
  });
});

describe('hybrid cache, history, range requests, and cron cleanup', () => {
  it('fetches from origin on miss, caches in R2, serves subsequent requests from R2 with Range support, and cleans up on expiry', async () => {
    const { env, db, r2 } = createTestEnv();
    const { ctx, flush } = createMockCtx();
    const videoId = '7401234567890123456';
    const mp4Bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50, 1, 2, 3, 4]);
    let originCalls = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      originCalls += 1;
      const url = typeof input === 'string' ? input : input.toString();
      expect(url).toBe('https://origin.example.com/download');
      expect(new Headers(init?.headers).get('X-Origin-Token')).toBe('origin-secret');
      return new Response(mp4Bytes, {
        status: 200,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(mp4Bytes.length),
          'X-Video-Id': videoId,
          'X-Video-Title': encodeURIComponent('测试缓存视频'),
        },
      });
    };

    // 1. First POST /download -> Cache MISS -> calls origin + stores in R2 + records D1
    const resp1 = await handleRequest(
      new Request('https://dl.example.com/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ text: `https://www.douyin.com/video/${videoId}` }).toString(),
      }),
      env,
      ctx,
      mockFetch
    );
    expect(resp1.status).toBe(200);
    expect(resp1.headers.get('X-Cache')).toBe('MISS');
    expect(new Uint8Array(await resp1.arrayBuffer())).toEqual(mp4Bytes);
    await flush();

    expect(originCalls).toBe(1);
    expect(r2.objects.has(`videos/${videoId}.mp4`)).toBe(true);
    expect(db.rows.get(videoId)?.download_count).toBe(1);
    expect(db.rows.get(videoId)?.r2_key).toBe(`videos/${videoId}.mp4`);

    // 2. GET /api/history lists cached item
    const histResp = await handleRequest(new Request('https://dl.example.com/api/history'), env, ctx);
    expect(histResp.status).toBe(200);
    const histJson = (await histResp.json()) as { items: Array<{ videoId: string; cached: boolean; downloadCount: number }> };
    expect(histJson.items).toHaveLength(1);
    expect(histJson.items[0].videoId).toBe(videoId);
    expect(histJson.items[0].cached).toBe(true);
    expect(histJson.items[0].downloadCount).toBe(1);

    // 3. Second GET /videos/<id> -> Cache HIT (no origin call)
    const resp2 = await handleRequest(
      new Request(`https://dl.example.com/videos/${videoId}`),
      env,
      ctx,
      mockFetch
    );
    expect(resp2.status).toBe(200);
    expect(resp2.headers.get('X-Cache')).toBe('HIT');
    expect(new Uint8Array(await resp2.arrayBuffer())).toEqual(mp4Bytes);
    await flush();
    expect(originCalls).toBe(1);
    expect(db.rows.get(videoId)?.download_count).toBe(2);

    // 4. Partial Range request on cached video -> 206 Partial Content
    const rangeResp = await handleRequest(
      new Request(`https://dl.example.com/videos/${videoId}`, {
        headers: { Range: 'bytes=4-7' },
      }),
      env,
      ctx,
      mockFetch
    );
    expect(rangeResp.status).toBe(206);
    expect(rangeResp.headers.get('Content-Range')).toBe(`bytes 4-7/${mp4Bytes.length}`);
    expect(new TextDecoder().decode(await rangeResp.arrayBuffer())).toBe('ftyp');
    await flush();
    // Mid-stream Range chunk should not increment download_count.
    expect(db.rows.get(videoId)?.download_count).toBe(2);

    // 5. Scheduled cleanup after 25 hours removes R2 object but keeps D1 history row
    const futureMs = Date.now() + 25 * 3600 * 1000;
    const cleanup = await cleanupExpiredCache(env, futureMs);
    expect(cleanup.deletedCount).toBe(1);
    expect(r2.objects.has(`videos/${videoId}.mp4`)).toBe(false);
    expect(db.rows.get(videoId)?.r2_key).toBeNull();
    expect(db.rows.get(videoId)?.download_count).toBe(2);

    // 6. DELETE /api/history/<id> removes the D1 history record
    const delResp = await handleRequest(
      new Request(`https://dl.example.com/api/history/${videoId}`, { method: 'DELETE' }),
      env,
      ctx
    );
    expect(delResp.status).toBe(200);
    expect(db.rows.has(videoId)).toBe(false);
  });

  it('builds session cookie without Secure flag on local http dev', () => {
    const cookie = buildSessionSetCookie('123.abc', false);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).not.toContain('Secure');
  });
});
