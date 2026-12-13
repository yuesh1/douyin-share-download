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
import { validateWebhookUrl } from '../src/tasks';
import type { DownloadRow, Env, TaskResponse, TaskRow, TaskStatus, WebhookStatus } from '../src/types';

class MockD1Database {
  rows = new Map<string, DownloadRow>();
  tasks = new Map<string, TaskRow>();

  prepare(sql: string) {
    const db = this;
    let bound: unknown[] = [];

    const stmt = {
      bind(...args: unknown[]) {
        bound = args;
        return stmt;
      },
      async first<T>() {
        if (sql.includes('FROM downloads') && sql.includes('WHERE video_id = ?')) {
          const row = db.rows.get(String(bound[0]));
          return (row ? { ...row } : null) as T | null;
        }
        if (sql.includes('FROM tasks') && sql.includes('WHERE task_id = ?')) {
          const row = db.tasks.get(String(bound[0]));
          return (row ? { ...row } : null) as T | null;
        }
        throw new Error(`Unhandled first SQL: ${sql}`);
      },
      async all<T>() {
        if (sql.includes('FROM downloads') && sql.includes('ORDER BY last_downloaded_at DESC')) {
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
        if (sql.includes('FROM tasks') && sql.includes('WHERE status = ?')) {
          const status = String(bound[0]) as TaskStatus;
          const limit = Number(bound[1]);
          const offset = Number(bound[2]);
          const results = [...db.tasks.values()]
            .filter((t) => t.status === status)
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
            .slice(offset, offset + limit)
            .map((t) => ({ ...t }));
          return { results: results as T[] };
        }
        if (sql.includes('FROM tasks') && sql.includes('ORDER BY created_at DESC')) {
          const limit = Number(bound[0]);
          const offset = Number(bound[1]);
          const results = [...db.tasks.values()]
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
            .slice(offset, offset + limit)
            .map((t) => ({ ...t }));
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
        if (sql.startsWith('INSERT INTO tasks')) {
          const [
            task_id,
            status,
            source_text,
            video_id,
            title,
            file_size,
            cached,
            expires_at,
            error,
            error_status,
            webhook_url,
            webhook_status,
            webhook_http_status,
            webhook_error,
            created_at,
            updated_at,
            completed_at,
          ] = bound as [
            string,
            TaskStatus,
            string,
            string | null,
            string | null,
            number | null,
            number,
            string | null,
            string | null,
            number | null,
            string | null,
            WebhookStatus | null,
            number | null,
            string | null,
            string,
            string,
            string | null,
          ];
          db.tasks.set(task_id, {
            task_id,
            status,
            source_text,
            video_id,
            title,
            file_size,
            cached,
            expires_at,
            error,
            error_status,
            webhook_url,
            webhook_status,
            webhook_http_status,
            webhook_error,
            created_at,
            updated_at,
            completed_at,
          });
          return { success: true };
        }
        if (sql.includes('UPDATE tasks') && sql.includes("SET status = 'processing'")) {
          const [videoId, updatedAt, taskId] = bound as [string | null, string, string];
          const task = db.tasks.get(taskId);
          if (task) {
            task.status = 'processing';
            task.video_id = videoId ?? task.video_id;
            task.updated_at = updatedAt;
          }
          return { success: true };
        }
        if (sql.includes('UPDATE tasks') && sql.includes("SET status = 'completed'")) {
          const [videoId, title, fileSize, cached, expiresAt, updatedAt, completedAt, taskId] = bound as [
            string,
            string,
            number | null,
            number,
            string | null,
            string,
            string,
            string,
          ];
          const task = db.tasks.get(taskId);
          if (task) {
            task.status = 'completed';
            task.video_id = videoId;
            task.title = title;
            task.file_size = fileSize;
            task.cached = cached;
            task.expires_at = expiresAt;
            task.error = null;
            task.error_status = null;
            task.updated_at = updatedAt;
            task.completed_at = completedAt;
          }
          return { success: true };
        }
        if (sql.includes('UPDATE tasks') && sql.includes("SET status = 'failed'")) {
          const [videoId, error, errorStatus, updatedAt, completedAt, taskId] = bound as [
            string | null,
            string,
            number,
            string,
            string,
            string,
          ];
          const task = db.tasks.get(taskId);
          if (task) {
            task.status = 'failed';
            task.video_id = videoId ?? task.video_id;
            task.error = error;
            task.error_status = errorStatus;
            task.updated_at = updatedAt;
            task.completed_at = completedAt;
          }
          return { success: true };
        }
        if (sql.includes('UPDATE tasks') && sql.includes('SET webhook_status = ?')) {
          const [webhookStatus, httpStatus, webhookError, updatedAt, taskId] = bound as [
            WebhookStatus,
            number | null,
            string | null,
            string,
            string,
          ];
          const task = db.tasks.get(taskId);
          if (task) {
            task.webhook_status = webhookStatus;
            task.webhook_http_status = httpStatus;
            task.webhook_error = webhookError;
            task.updated_at = updatedAt;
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

  async head(key: string) {
    const entry = this.objects.get(key);
    if (!entry) {
      return null;
    }
    return {
      key,
      size: entry.bytes.length,
      httpMetadata: entry.httpMetadata,
      customMetadata: entry.customMetadata,
    };
  }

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

describe('async task API (/api/v1/tasks), API_TOKEN auth, and webhooks', () => {
  it('validates webhook URLs and blocks SSRF/private hosts', () => {
    expect(validateWebhookUrl(undefined)).toBeNull();
    expect(validateWebhookUrl('')).toBeNull();
    expect(validateWebhookUrl('https://hooks.example.com/douyin')).toBe('https://hooks.example.com/douyin');
    expect(() => validateWebhookUrl('http://hooks.example.com/douyin')).toThrow();
    expect(() => validateWebhookUrl('https://localhost/hook')).toThrow();
    expect(() => validateWebhookUrl('https://127.0.0.1/hook')).toThrow();
    expect(() => validateWebhookUrl('https://192.168.1.10/hook')).toThrow();
    expect(() => validateWebhookUrl('https://10.0.0.1/hook')).toThrow();
    expect(() => validateWebhookUrl('https://169.254.169.254/latest')).toThrow();
    expect(() => validateWebhookUrl('https://user:pass@hooks.example.com/hook')).toThrow();
  });

  it('enforces API_TOKEN on /api/v1/tasks and allows Bearer or X-API-Key (including /videos/:id when APP_PASSWORD is set)', async () => {
    const { env } = createTestEnv({
      API_TOKEN: 'api-secret-123',
      APP_PASSWORD: 'web-password',
    });
    const { ctx } = createMockCtx();

    const unauth = await handleRequest(new Request('https://dl.example.com/api/v1/tasks'), env, ctx);
    expect(unauth.status).toBe(401);

    const wrong = await handleRequest(
      new Request('https://dl.example.com/api/v1/tasks', {
        headers: { Authorization: 'Bearer wrong' },
      }),
      env,
      ctx
    );
    expect(wrong.status).toBe(401);

    const bearerOk = await handleRequest(
      new Request('https://dl.example.com/api/v1/tasks', {
        headers: { Authorization: 'Bearer api-secret-123' },
      }),
      env,
      ctx
    );
    expect(bearerOk.status).toBe(200);

    const headerOk = await handleRequest(
      new Request('https://dl.example.com/api/v1/tasks', {
        headers: { 'X-API-Key': 'api-secret-123' },
      }),
      env,
      ctx
    );
    expect(headerOk.status).toBe(200);

    // API_TOKEN also works on /api/history when APP_PASSWORD is enabled.
    const histOk = await handleRequest(
      new Request('https://dl.example.com/api/history', {
        headers: { Authorization: 'Bearer api-secret-123' },
      }),
      env,
      ctx
    );
    expect(histOk.status).toBe(200);
  });

  it('creates an async task (202), processes in background into R2, delivers signed webhook, and returns 200 immediately on cache hit', async () => {
    const { env, db, r2 } = createTestEnv({ API_TOKEN: 'svc-token' });
    const { ctx, flush } = createMockCtx();
    const videoId = '7401234567890123456';
    const mp4Bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50, 9, 8, 7, 6]);
    let originCalls = 0;
    const webhookCalls: Array<{ url: string; headers: Headers; body: string }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://hooks.example.com/douyin') {
        webhookCalls.push({
          url,
          headers: new Headers(init?.headers),
          body: String(init?.body || ''),
        });
        return new Response('ok', { status: 200 });
      }
      if (url === 'https://origin.example.com/download') {
        originCalls += 1;
        return new Response(mp4Bytes, {
          status: 200,
          headers: {
            'Content-Type': 'video/mp4',
            'Content-Length': String(mp4Bytes.length),
            'X-Video-Id': videoId,
            'X-Video-Title': encodeURIComponent('异步测试视频'),
          },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    // 1. Submit async task -> 202 Accepted
    const createResp = await handleRequest(
      new Request('https://dl.example.com/api/v1/tasks', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer svc-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          text: `复制打开抖音 https://www.douyin.com/video/${videoId}`,
          webhookUrl: 'https://hooks.example.com/douyin',
          webhookSecret: 'hook-secret',
        }),
      }),
      env,
      ctx,
      mockFetch
    );
    expect(createResp.status).toBe(202);
    const created = (await createResp.json()) as TaskResponse;
    expect(created.status).toBe('pending');
    expect(created.videoId).toBe(videoId);
    expect(created.statusUrl).toBe(`https://dl.example.com/api/v1/tasks/${created.taskId}`);
    expect(created.downloadUrl).toBeNull();

    // 2. Run background job
    await flush();

    // 3. Poll task -> completed with R2 cache & delivered webhook
    const pollResp = await handleRequest(
      new Request(`https://dl.example.com/api/v1/tasks/${created.taskId}`, {
        headers: { Authorization: 'Bearer svc-token' },
      }),
      env,
      ctx
    );
    expect(pollResp.status).toBe(200);
    const completed = (await pollResp.json()) as TaskResponse;
    expect(completed.status).toBe('completed');
    expect(completed.videoId).toBe(videoId);
    expect(completed.title).toBe('异步测试视频');
    expect(completed.fileSize).toBe(mp4Bytes.length);
    expect(completed.cached).toBe(true);
    expect(completed.downloadUrl).toBe(`https://dl.example.com/videos/${videoId}`);
    expect(completed.webhook?.status).toBe('delivered');
    expect(completed.webhook?.httpStatus).toBe(200);

    expect(originCalls).toBe(1);
    expect(r2.objects.has(`videos/${videoId}.mp4`)).toBe(true);
    expect(db.rows.get(videoId)?.r2_key).toBe(`videos/${videoId}.mp4`);

    // Verify signed webhook payload
    expect(webhookCalls).toHaveLength(1);
    expect(webhookCalls[0].headers.get('X-Douyin-Event')).toBe('task.completed');
    expect(webhookCalls[0].headers.get('X-Douyin-Task-Id')).toBe(created.taskId);
    expect(webhookCalls[0].headers.get('X-Webhook-Signature')).toMatch(/^sha256=[0-9a-f]{64}$/);
    const hookJson = JSON.parse(webhookCalls[0].body) as { event: string; task: TaskResponse };
    expect(hookJson.event).toBe('task.completed');
    expect(hookJson.task.downloadUrl).toBe(`https://dl.example.com/videos/${videoId}`);

    // 4. Submit same video ID again -> fast-path 200 OK cache hit without hitting origin
    const hitResp = await handleRequest(
      new Request('https://dl.example.com/api/v1/tasks', {
        method: 'POST',
        headers: {
          'X-API-Key': 'svc-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text: videoId }),
      }),
      env,
      ctx,
      mockFetch
    );
    expect(hitResp.status).toBe(200);
    const hitBody = (await hitResp.json()) as TaskResponse;
    expect(hitBody.status).toBe('completed');
    expect(hitBody.cached).toBe(true);
    expect(hitBody.downloadUrl).toBe(`https://dl.example.com/videos/${videoId}`);
    expect(originCalls).toBe(1);

    // 5. List completed tasks
    const listResp = await handleRequest(
      new Request('https://dl.example.com/api/v1/tasks?status=completed', {
        headers: { Authorization: 'Bearer svc-token' },
      }),
      env,
      ctx
    );
    expect(listResp.status).toBe(200);
    const listJson = (await listResp.json()) as { items: TaskResponse[] };
    expect(listJson.items).toHaveLength(2);
  });

  it('marks task failed and sends task.failed webhook when origin returns an error', async () => {
    const { env } = createTestEnv({ API_TOKEN: 'svc-token' });
    const { ctx, flush } = createMockCtx();
    const webhookEvents: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://hooks.example.com/fail') {
        webhookEvents.push(new Headers(init?.headers).get('X-Douyin-Event') || '');
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ error: '作品不存在或已设为私密。' }), {
        status: 422,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const createResp = await handleRequest(
      new Request('https://dl.example.com/api/v1/tasks', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer svc-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          text: 'https://www.douyin.com/video/7401234567890123456',
          webhookUrl: 'https://hooks.example.com/fail',
        }),
      }),
      env,
      ctx,
      mockFetch
    );
    expect(createResp.status).toBe(202);
    const created = (await createResp.json()) as TaskResponse;

    await flush();

    const pollResp = await handleRequest(
      new Request(`https://dl.example.com/api/v1/tasks/${created.taskId}`, {
        headers: { Authorization: 'Bearer svc-token' },
      }),
      env,
      ctx
    );
    const failed = (await pollResp.json()) as TaskResponse;
    expect(failed.status).toBe('failed');
    expect(failed.error).toBe('作品不存在或已设为私密。');
    expect(failed.errorStatus).toBe(422);
    expect(failed.downloadUrl).toBeNull();
    expect(failed.webhook?.status).toBe('delivered');
    expect(webhookEvents).toEqual(['task.failed']);
  });

  it('renders API integration status and examples on the home page without leaking secrets', async () => {
    const { env } = createTestEnv({
      API_TOKEN: 'super-secret-api-token',
      ORIGIN_URL: 'https://private-origin.example.com',
      ORIGIN_TOKEN: 'super-secret-origin-token',
    });
    const { ctx } = createMockCtx();

    const resp = await handleRequest(
      new Request('https://dl.example.com/', {
        headers: { Authorization: 'Bearer super-secret-api-token' },
      }),
      env,
      ctx
    );
    expect(resp.status).toBe(200);
    const html = await resp.text();

    expect(html).toContain('异步 API 接入');
    expect(html).toContain('Agent 一键接入（MCP &amp; Skill）');
    expect(html).toContain('一键复制给所有 Agent（MCP + Skill）');
    expect(html).toContain('https://dl.example.com/mcp');
    expect(html).toContain('https://dl.example.com/skill.md');
    expect(html).toContain('agent-token-input');
    expect(html).toContain('https://dl.example.com');
    expect(html).toContain('/api/v1/tasks');
    expect(html).toContain('已启用 API_TOKEN');
    expect(html).toContain('已连接回源');
    expect(html).not.toContain('super-secret-api-token');
    expect(html).not.toContain('super-secret-origin-token');
    expect(html).not.toContain('private-origin.example.com');
  });
});

describe('Remote MCP Server & Agent Skill endpoints', () => {
  it('handles CORS preflight, GET 405, DELETE 204, and API_TOKEN auth on /mcp', async () => {
    const { env } = createTestEnv({ API_TOKEN: 'mcp-secret-token' });
    const { ctx } = createMockCtx();

    const preflight = await handleRequest(
      new Request('https://dl.example.com/mcp', { method: 'OPTIONS' }),
      env,
      ctx
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const unauth = await handleRequest(
      new Request('https://dl.example.com/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      env,
      ctx
    );
    expect(unauth.status).toBe(401);

    const getResp = await handleRequest(
      new Request('https://dl.example.com/mcp', {
        method: 'GET',
        headers: { Authorization: 'Bearer mcp-secret-token' },
      }),
      env,
      ctx
    );
    expect(getResp.status).toBe(405);
    expect(getResp.headers.get('Allow')).toContain('POST');

    const delResp = await handleRequest(
      new Request('https://dl.example.com/mcp', {
        method: 'DELETE',
        headers: { 'X-API-Key': 'mcp-secret-token' },
      }),
      env,
      ctx
    );
    expect(delResp.status).toBe(204);
  });

  it('supports MCP initialize, notifications/initialized, tools/list, and download_douyin_video (sync + async + history)', async () => {
    const { env, r2 } = createTestEnv({ API_TOKEN: 'mcp-token' });
    const { ctx, flush } = createMockCtx();
    const videoId = '7401234567890123499';
    const mp4Bytes = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 9, 8, 7, 6]);
    let originCalls = 0;

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://origin.example.com/download') {
        originCalls += 1;
        return new Response(mp4Bytes, {
          status: 200,
          headers: {
            'Content-Type': 'video/mp4',
            'Content-Length': String(mp4Bytes.length),
            'X-Video-Id': videoId,
            'X-Video-Title': encodeURIComponent('MCP 测试视频'),
          },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const mcpPost = (payload: unknown) =>
      handleRequest(
        new Request('https://dl.example.com/mcp', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer mcp-token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        }),
        env,
        ctx,
        mockFetch
      );

    // 1. initialize
    const initResp = await mcpPost({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
    });
    expect(initResp.status).toBe(200);
    const initJson = (await initResp.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string }; capabilities: { tools: unknown } };
    };
    expect(initJson.result.protocolVersion).toBe('2025-06-18');
    expect(initJson.result.serverInfo.name).toBe('douyin-share-download');
    expect(initJson.result.capabilities.tools).toBeDefined();

    // 2. notifications/initialized -> 202 Accepted
    const notifResp = await mcpPost({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notifResp.status).toBe(202);

    // 3. tools/list
    const listResp = await mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(listResp.status).toBe(200);
    const listJson = (await listResp.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listJson.result.tools.map((t) => t.name)).toEqual([
      'download_douyin_video',
      'get_download_task',
      'list_recent_downloads',
    ]);

    // 4. tools/call download_douyin_video (sync) -> fetches origin, caches in R2, returns downloadUrl & curl command
    const dlResp = await mcpPost({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'download_douyin_video',
        arguments: { text: `复制打开抖音 https://www.douyin.com/video/${videoId}` },
      },
    });
    expect(dlResp.status).toBe(200);
    const dlJson = (await dlResp.json()) as {
      result: {
        isError?: boolean;
        content: Array<{ type: string; text: string }>;
        structuredContent: {
          videoId: string;
          title: string;
          filename: string;
          cached: boolean;
          downloadUrl: string;
          downloadCommand: string;
        };
      };
    };
    expect(dlJson.result.isError).toBeUndefined();
    expect(dlJson.result.structuredContent.videoId).toBe(videoId);
    expect(dlJson.result.structuredContent.title).toBe('MCP 测试视频');
    expect(dlJson.result.structuredContent.filename).toBe(`MCP 测试视频-${videoId}.mp4`);
    expect(dlJson.result.structuredContent.cached).toBe(true);
    expect(dlJson.result.structuredContent.downloadUrl).toBe(`https://dl.example.com/videos/${videoId}`);
    expect(dlJson.result.structuredContent.downloadCommand).toContain('curl -fL');
    expect(dlJson.result.structuredContent.downloadCommand).not.toContain('mcp-token');
    expect(originCalls).toBe(1);
    expect(r2.objects.has(`videos/${videoId}.mp4`)).toBe(true);

    // 5. tools/call download_douyin_video (async=true) -> hits cache immediately and works with get_download_task
    const asyncResp = await mcpPost({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'download_douyin_video',
        arguments: { text: videoId, async: true },
      },
    });
    const asyncJson = (await asyncResp.json()) as {
      result: { structuredContent: { taskId: string; status: string; downloadUrl: string } };
    };
    expect(asyncJson.result.structuredContent.status).toBe('completed');
    expect(asyncJson.result.structuredContent.downloadUrl).toBe(`https://dl.example.com/videos/${videoId}`);
    expect(originCalls).toBe(1);

    const taskResp = await mcpPost({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'get_download_task',
        arguments: { taskId: asyncJson.result.structuredContent.taskId },
      },
    });
    const taskJson = (await taskResp.json()) as {
      result: { structuredContent: { taskId: string; status: string } };
    };
    expect(taskJson.result.structuredContent.taskId).toBe(asyncJson.result.structuredContent.taskId);
    expect(taskJson.result.structuredContent.status).toBe('completed');

    // 6. tools/call list_recent_downloads
    const histResp = await mcpPost({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'list_recent_downloads', arguments: { limit: 5 } },
    });
    const histJson = (await histResp.json()) as {
      result: { structuredContent: { count: number; items: Array<{ videoId: string; downloadUrl: string }> } };
    };
    expect(histJson.result.structuredContent.count).toBe(1);
    expect(histJson.result.structuredContent.items[0].videoId).toBe(videoId);
    expect(histJson.result.structuredContent.items[0].downloadUrl).toBe(
      `https://dl.example.com/videos/${videoId}`
    );

    // 7. tools/call with invalid share text returns MCP isError: true
    const badResp = await mcpPost({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'download_douyin_video', arguments: { text: 'not a douyin link' } },
    });
    const badJson = (await badResp.json()) as { result: { isError: boolean } };
    expect(badJson.result.isError).toBe(true);

    await flush();
  });

  it('serves /skill.md, /SKILL.md, and /mcp.json with dynamic origin URL and without leaking secrets', async () => {
    const { env } = createTestEnv({
      APP_PASSWORD: 'web-password',
      API_TOKEN: 'secret-api-token-value',
    });
    const { ctx } = createMockCtx();

    // Unauthenticated request to /mcp.json returns 401 JSON
    const unauthMcp = await handleRequest(new Request('https://dl.example.com/mcp.json'), env, ctx);
    expect(unauthMcp.status).toBe(401);

    // Valid API_TOKEN grants access to /skill.md?download=1 and /mcp.json
    const skillResp = await handleRequest(
      new Request('https://dl.example.com/skill.md?download=1', {
        headers: { Authorization: 'Bearer secret-api-token-value' },
      }),
      env,
      ctx
    );
    expect(skillResp.status).toBe(200);
    expect(skillResp.headers.get('Content-Type')).toContain('text/markdown');
    expect(skillResp.headers.get('Content-Disposition')).toBe('attachment; filename="SKILL.md"');
    const skillText = await skillResp.text();
    expect(skillText).toContain('name: douyin-share-download');
    expect(skillText).toContain('https://dl.example.com/api/v1/tasks');
    expect(skillText).toContain('https://dl.example.com/mcp');
    expect(skillText).toContain('<API_TOKEN>');
    expect(skillText).not.toContain('secret-api-token-value');
    expect(skillText).not.toContain('web-password');

    const upperSkillResp = await handleRequest(
      new Request('https://dl.example.com/SKILL.md', {
        headers: { 'X-API-Key': 'secret-api-token-value' },
      }),
      env,
      ctx
    );
    expect(upperSkillResp.status).toBe(200);

    const mcpJsonResp = await handleRequest(
      new Request('https://dl.example.com/mcp.json', {
        headers: { Authorization: 'Bearer secret-api-token-value' },
      }),
      env,
      ctx
    );
    expect(mcpJsonResp.status).toBe(200);
    const mcpConfig = (await mcpJsonResp.json()) as {
      mcpServers: { 'douyin-share-download': { type: string; url: string; headers?: { Authorization: string } } };
    };
    expect(mcpConfig.mcpServers['douyin-share-download'].type).toBe('http');
    expect(mcpConfig.mcpServers['douyin-share-download'].url).toBe('https://dl.example.com/mcp');
    expect(mcpConfig.mcpServers['douyin-share-download'].headers?.Authorization).toBe('Bearer <API_TOKEN>');
  });
});

describe('security hardening (fail-closed, headers, robots.txt, CSRF)', () => {
  it('fails closed on web routes when API_TOKEN is set without APP_PASSWORD unless ALLOW_PUBLIC_WEB=true', async () => {
    const { env } = createTestEnv({ API_TOKEN: 'only-api-token' });
    const { ctx } = createMockCtx();

    const homeUnauth = await handleRequest(new Request('https://dl.example.com/'), env, ctx);
    expect(homeUnauth.status).toBe(401);
    expect(await homeUnauth.text()).toContain('APP_PASSWORD');

    const loginUnauth = await handleRequest(new Request('https://dl.example.com/login'), env, ctx);
    expect(loginUnauth.status).toBe(401);

    const histUnauth = await handleRequest(new Request('https://dl.example.com/api/history'), env, ctx);
    expect(histUnauth.status).toBe(401);

    const videoUnauth = await handleRequest(
      new Request('https://dl.example.com/videos/7401234567890123456'),
      env,
      ctx
    );
    expect(videoUnauth.status).toBe(401);

    // Valid API_TOKEN is allowed.
    const histAuthed = await handleRequest(
      new Request('https://dl.example.com/api/history', {
        headers: { Authorization: 'Bearer only-api-token' },
      }),
      env,
      ctx
    );
    expect(histAuthed.status).toBe(200);

    // Explicit opt-in ALLOW_PUBLIC_WEB=true re-enables public web access while keeping /api/v1 protected.
    const { env: publicEnv } = createTestEnv({
      API_TOKEN: 'only-api-token',
      ALLOW_PUBLIC_WEB: 'true',
    });
    const publicHome = await handleRequest(new Request('https://dl.example.com/'), publicEnv, ctx);
    expect(publicHome.status).toBe(200);
    const protectedTasks = await handleRequest(
      new Request('https://dl.example.com/api/v1/tasks'),
      publicEnv,
      ctx
    );
    expect(protectedTasks.status).toBe(401);
  });

  it('serves /robots.txt and attaches security headers including CSP on HTML', async () => {
    const { env } = createTestEnv({ APP_PASSWORD: 'pass' });
    const { ctx } = createMockCtx();

    const robots = await handleRequest(new Request('https://dl.example.com/robots.txt'), env, ctx);
    expect(robots.status).toBe(200);
    expect(await robots.text()).toBe('User-agent: *\nDisallow: /\n');
    expect(robots.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(robots.headers.get('X-Frame-Options')).toBe('DENY');
    expect(robots.headers.get('Referrer-Policy')).toBe('same-origin');
    expect(robots.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');

    const loginPage = await handleRequest(new Request('https://dl.example.com/login'), env, ctx);
    expect(loginPage.status).toBe(200);
    expect(loginPage.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(loginPage.headers.get('X-Frame-Options')).toBe('DENY');

    const redirectResp = await handleRequest(new Request('https://dl.example.com/'), env, ctx);
    expect(redirectResp.status).toBe(302);
    expect(redirectResp.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  });

  it('rejects cross-site POST requests while allowing same-origin form posts with Origin: null', async () => {
    const { env } = createTestEnv({ APP_PASSWORD: 'pass' });
    const { ctx } = createMockCtx();

    const crossSiteResp = await handleRequest(
      new Request('https://dl.example.com/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: 'password=pass',
      }),
      env,
      ctx
    );
    expect(crossSiteResp.status).toBe(403);

    const nullOriginResp = await handleRequest(
      new Request('https://dl.example.com/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'null',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: 'password=pass',
      }),
      env,
      ctx
    );
    expect(nullOriginResp.status).toBe(302);
    expect(nullOriginResp.headers.get('Set-Cookie')).toContain('dsd_session=');
  });

  it('trims accidental surrounding whitespace/newlines in API_TOKEN and APP_PASSWORD secrets', async () => {
    const { env } = createTestEnv({
      API_TOKEN: 'api-secret-trimmed\n',
      APP_PASSWORD: '  web-pass-trimmed\r\n',
    });
    const { ctx } = createMockCtx();

    const apiOk = await handleRequest(
      new Request('https://dl.example.com/api/v1/tasks', {
        headers: { Authorization: 'Bearer api-secret-trimmed' },
      }),
      env,
      ctx
    );
    expect(apiOk.status).toBe(200);

    const loginOk = await handleRequest(
      new Request('https://dl.example.com/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'password=web-pass-trimmed&next=/',
      }),
      env,
      ctx
    );
    expect(loginOk.status).toBe(302);
    expect(loginOk.headers.get('Set-Cookie')).toContain('dsd_session=');
  });
});
