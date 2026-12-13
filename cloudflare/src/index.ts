import { buildMcpConfigObject, buildSkillMarkdown } from './agent';
import {
  buildClearSessionCookie,
  buildSessionSetCookie,
  createSessionToken,
  getAppPassword,
  isApiAuthorized,
  isApiTokenEnabled,
  isAuthEnabled,
  isAuthenticated,
  isWebAuthRequired,
  sanitizeNextPath,
  verifyPassword,
} from './auth';
import {
  cleanupExpiredCache,
  fetchFromOriginAndCache,
  r2KeyForVideo,
  tryServeCachedVideo,
} from './cache';
import {
  clearCacheMetadata,
  deleteDownloadRecord,
  listDownloads,
  rowToHistoryItem,
} from './db';
import { isValidVideoId, resolveVideoId } from './douyin';
import { handleMcpRequest } from './mcp';
import { handleCreateTask, handleGetTask, handleListTasks } from './tasks';
import { AppError, getCacheTtlHours, getMaxCacheBytes, type Env } from './types';
import { renderErrorPage, renderHomePage, renderLoginPage } from './ui';

function wantsJson(request: Request): boolean {
  const accept = request.headers.get('Accept') || '';
  return accept.includes('application/json');
}

function htmlResponse(html: string, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'private, no-store');
  return new Response(html, { status, headers });
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'private, no-store');
  return new Response(JSON.stringify(data), { status, headers });
}

function errorResponse(request: Request, message: string, status: number): Response {
  if (wantsJson(request) || new URL(request.url).pathname.startsWith('/api/')) {
    return jsonResponse({ error: message }, status);
  }
  return htmlResponse(renderErrorPage(message), status);
}

const HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'";

function applySecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'same-origin');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  const contentType = headers.get('Content-Type') || '';
  if (contentType.includes('text/html') && !headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', HTML_CSP);
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function checkSameOrigin(request: Request): void {
  const fetchSite = (request.headers.get('Sec-Fetch-Site') || '').trim().toLowerCase();
  if (fetchSite === 'cross-site') {
    throw new AppError('请在下载页面内提交请求。', 403);
  }

  const origin = (request.headers.get('Origin') || '').trim();
  if (!origin || origin.toLowerCase() === 'null') {
    return;
  }
  const reqHost = new URL(request.url).host;
  let originHost = '';
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new AppError('请在下载页面内提交请求。', 403);
  }
  if (originHost !== reqHost) {
    throw new AppError('请在下载页面内提交请求。', 403);
  }
}

function failClosedWebResponse(request: Request, path: string): Response {
  if (wantsJson(request) || path.startsWith('/api/') || path === '/mcp.json') {
    return jsonResponse(
      { error: 'API 鉴权失败，请提供有效的 Authorization: Bearer <API_TOKEN> 或 X-API-Key。' },
      401
    );
  }
  return htmlResponse(
    renderErrorPage(
      '当前实例已启用 API_TOKEN，但未配置网页访问口令（APP_PASSWORD），已默认拒绝匿名访问。请配置 APP_PASSWORD 后重试，或使用 API_TOKEN 访问。'
    ),
    401
  );
}

async function handleLoginPost(request: Request, env: Env, url: URL): Promise<Response> {
  checkSameOrigin(request);
  const expectedPassword = getAppPassword(env);
  if (!expectedPassword) {
    return Response.redirect(new URL('/', url).toString(), 302);
  }

  const form = await request.formData();
  const password = String(form.get('password') || '').trim();
  const nextPath = sanitizeNextPath(String(form.get('next') || '/'));

  const valid = await verifyPassword(password, expectedPassword);
  if (!valid) {
    return htmlResponse(renderLoginPage({ error: '访问口令不正确，请重试。', next: nextPath }), 401);
  }

  const token = await createSessionToken(expectedPassword);
  const isSecure = url.protocol === 'https:';
  return new Response(null, {
    status: 302,
    headers: {
      Location: nextPath,
      'Set-Cookie': buildSessionSetCookie(token, isSecure),
      'Cache-Control': 'private, no-store',
    },
  });
}

async function handleDownloadPost(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  fetcher: typeof fetch
): Promise<Response> {
  checkSameOrigin(request);

  const contentType = request.headers.get('Content-Type') || '';
  let text = '';
  if (contentType.includes('application/json')) {
    const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
    text = typeof body?.text === 'string' ? body.text : '';
  } else {
    const form = await request.formData();
    text = String(form.get('text') || '');
  }

  if (text.length > 32 * 1024) {
    throw new AppError('提交内容过长。', 413);
  }

  const videoId = await resolveVideoId(text, env, fetcher);

  const cached = await tryServeCachedVideo(request, env, ctx, {
    videoId,
    sourceText: text,
  });
  if (cached) {
    return cached;
  }

  return fetchFromOriginAndCache(env, ctx, {
    videoId,
    sourceText: text,
    fetcher,
  });
}

async function handleVideoGet(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  videoId: string,
  fetcher: typeof fetch
): Promise<Response> {
  if (!isValidVideoId(videoId)) {
    throw new AppError('无效的视频 ID。', 400);
  }

  const cached = await tryServeCachedVideo(request, env, ctx, { videoId });
  if (cached) {
    return cached;
  }

  return fetchFromOriginAndCache(env, ctx, {
    videoId,
    sourceText: '',
    fetcher,
  });
}

export async function handleRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  return applySecurityHeaders(await routeRequest(request, env, ctx, fetcher));
}

async function routeRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  fetcher: typeof fetch
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const isSecure = url.protocol === 'https:';

  try {
    if (request.method === 'GET' && path === '/healthz') {
      return jsonResponse({ ok: true });
    }

    if (request.method === 'GET' && path === '/robots.txt') {
      return new Response('User-agent: *\nDisallow: /\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=86400',
        },
      });
    }

    if (path === '/mcp') {
      return await handleMcpRequest(request, env, ctx, url.origin, fetcher);
    }

    if (path === '/api/v1/tasks' || path.startsWith('/api/v1/tasks/')) {
      if (!(await isApiAuthorized(request, env))) {
        return jsonResponse(
          { error: 'API 鉴权失败，请提供有效的 Authorization: Bearer <API_TOKEN> 或 X-API-Key。' },
          401
        );
      }

      if (path === '/api/v1/tasks') {
        if (request.method === 'POST') {
          const { status, body } = await handleCreateTask(request, env, ctx, url.origin, fetcher);
          return jsonResponse(body, status);
        }
        if (request.method === 'GET') {
          const result = await handleListTasks(url, env, url.origin);
          return jsonResponse(result);
        }
        return jsonResponse({ error: '不支持的请求方法。' }, 405);
      }

      const taskMatch = /^\/api\/v1\/tasks\/([^/]+)$/.exec(path);
      if (taskMatch) {
        if (request.method === 'GET') {
          const task = await handleGetTask(decodeURIComponent(taskMatch[1]), env, url.origin);
          return jsonResponse(task);
        }
        return jsonResponse({ error: '不支持的请求方法。' }, 405);
      }

      return jsonResponse({ error: '接口不存在。' }, 404);
    }

    if (path === '/login') {
      if (request.method === 'GET') {
        if (!isAuthEnabled(env)) {
          if (isWebAuthRequired(env) && !(await isAuthenticated(request, env))) {
            return failClosedWebResponse(request, path);
          }
          return Response.redirect(new URL('/', url).toString(), 302);
        }
        if (await isAuthenticated(request, env)) {
          return Response.redirect(new URL('/', url).toString(), 302);
        }
        const nextPath = sanitizeNextPath(url.searchParams.get('next'));
        return htmlResponse(renderLoginPage({ next: nextPath }));
      }
      if (request.method === 'POST') {
        if (!isAuthEnabled(env) && isWebAuthRequired(env)) {
          return failClosedWebResponse(request, path);
        }
        return await handleLoginPost(request, env, url);
      }
      return errorResponse(request, '不支持的请求方法。', 405);
    }

    if (path === '/logout' && request.method === 'POST') {
      checkSameOrigin(request);
      return new Response(null, {
        status: 302,
        headers: {
          Location: isAuthEnabled(env) ? '/login' : '/',
          'Set-Cookie': buildClearSessionCookie(isSecure),
          'Cache-Control': 'private, no-store',
        },
      });
    }

    if (!(await isAuthenticated(request, env))) {
      if (!isAuthEnabled(env)) {
        return failClosedWebResponse(request, path);
      }
      if (wantsJson(request) || path.startsWith('/api/') || path === '/mcp.json') {
        return jsonResponse({ error: '请先输入访问口令登录。' }, 401);
      }
      const nextParam = encodeURIComponent(sanitizeNextPath(path + url.search));
      return Response.redirect(new URL(`/login?next=${nextParam}`, url).toString(), 302);
    }

    if (request.method === 'GET' && (path === '/skill.md' || path === '/SKILL.md')) {
      const markdown = buildSkillMarkdown({
        baseUrl: url.origin,
        apiTokenEnabled: isApiTokenEnabled(env),
        cacheTtlHours: getCacheTtlHours(env),
      });
      const headers = new Headers({
        'Content-Type': 'text/markdown; charset=utf-8',
        'Cache-Control': 'private, no-store',
      });
      if (url.searchParams.get('download') === '1') {
        headers.set('Content-Disposition', 'attachment; filename="SKILL.md"');
      }
      return new Response(markdown, { status: 200, headers });
    }

    if (request.method === 'GET' && path === '/mcp.json') {
      return jsonResponse(
        buildMcpConfigObject({
          baseUrl: url.origin,
          apiTokenEnabled: isApiTokenEnabled(env),
        })
      );
    }

    if (request.method === 'GET' && path === '/') {
      return htmlResponse(
        renderHomePage({
          authEnabled: isAuthEnabled(env),
          apiTokenEnabled: isApiTokenEnabled(env),
          originConfigured: Boolean((env.ORIGIN_URL || '').trim()),
          baseUrl: url.origin,
          cacheTtlHours: getCacheTtlHours(env),
          maxCacheMb: Math.max(1, Math.round(getMaxCacheBytes(env) / (1024 * 1024))),
        })
      );
    }

    if (request.method === 'POST' && path === '/download') {
      return await handleDownloadPost(request, env, ctx, fetcher);
    }

    const videoMatch = /^\/videos\/([^/]+)$/.exec(path);
    if (request.method === 'GET' && videoMatch) {
      return await handleVideoGet(request, env, ctx, decodeURIComponent(videoMatch[1]), fetcher);
    }

    if (request.method === 'GET' && path === '/api/history') {
      const limit = Number(url.searchParams.get('limit') || '50');
      const offset = Number(url.searchParams.get('offset') || '0');
      const rows = await listDownloads(
        env.DB,
        Number.isFinite(limit) ? limit : 50,
        Number.isFinite(offset) ? offset : 0
      );
      const nowMs = Date.now();
      return jsonResponse({
        items: rows.map((row) => rowToHistoryItem(row, nowMs)),
        cacheTtlHours: getCacheTtlHours(env),
      });
    }

    const historyDelMatch = /^\/api\/history\/([^/]+)$/.exec(path);
    if (request.method === 'DELETE' && historyDelMatch) {
      checkSameOrigin(request);
      const videoId = decodeURIComponent(historyDelMatch[1]);
      if (!isValidVideoId(videoId)) {
        throw new AppError('无效的视频 ID。', 400);
      }
      const deleted = await deleteDownloadRecord(env.DB, videoId);
      if (deleted?.r2_key) {
        await env.VIDEO_CACHE.delete(deleted.r2_key);
      } else {
        await env.VIDEO_CACHE.delete(r2KeyForVideo(videoId));
      }
      return jsonResponse({ deleted: Boolean(deleted), videoId });
    }

    const cacheDelMatch = /^\/api\/cache\/([^/]+)$/.exec(path);
    if (request.method === 'DELETE' && cacheDelMatch) {
      checkSameOrigin(request);
      const videoId = decodeURIComponent(cacheDelMatch[1]);
      if (!isValidVideoId(videoId)) {
        throw new AppError('无效的视频 ID。', 400);
      }
      await env.VIDEO_CACHE.delete(r2KeyForVideo(videoId));
      await clearCacheMetadata(env.DB, videoId);
      return jsonResponse({ cleared: true, videoId });
    }

    return errorResponse(request, '页面不存在。', 404);
  } catch (err) {
    if (err instanceof AppError) {
      return errorResponse(request, err.message, err.status);
    }
    console.error('Unhandled Worker error:', err);
    return errorResponse(request, '服务暂时不可用，请稍后重试。', 500);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleRequest(request, env, ctx);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      cleanupExpiredCache(env).then(({ deletedCount }) => {
        if (deletedCount > 0) {
          console.log(`Purged ${deletedCount} expired cached video(s) from R2.`);
        }
      })
    );
  },
};
