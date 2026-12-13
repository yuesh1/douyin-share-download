import { findValidCachedVideo, prepareVideoForTask } from './cache';
import {
  createTaskRecord,
  getTaskRecord,
  listTasks,
  markTaskCompleted,
  markTaskFailed,
  markTaskProcessing,
  rowToTaskResponse,
  updateTaskWebhookResult,
} from './db';
import { extractDirectVideoId, resolveVideoId } from './douyin';
import { AppError, type Env, type TaskResponse, type TaskStatus } from './types';

const TASK_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const VALID_TASK_STATUSES = new Set<TaskStatus>(['pending', 'processing', 'completed', 'failed']);
const encoder = new TextEncoder();

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '::1' ||
    host === '::'
  ) {
    return true;
  }

  // Block IPv6 unique local (fc00::/7) and link-local (fe80::/10)
  if (host.includes(':')) {
    if (/^(fc|fd|fe[89ab]|::ffff:127\.|::ffff:10\.|::ffff:192\.168\.|::ffff:169\.254\.)/i.test(host)) {
      return true;
    }
    return false;
  }

  // Block IPv4 loopback, private, link-local, CGNAT, and 0.0.0.0/8
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

export function validateWebhookUrl(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new AppError('webhookUrl 必须是字符串。', 400);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > 1024) {
    throw new AppError('webhookUrl 长度不能超过 1024 个字符。', 400);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError('webhookUrl 格式不正确。', 400);
  }
  if (parsed.protocol !== 'https:') {
    throw new AppError('webhookUrl 必须使用 https:// 协议。', 400);
  }
  if (parsed.username || parsed.password) {
    throw new AppError('webhookUrl 不能包含内嵌认证信息。', 400);
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new AppError('webhookUrl 不能指向本机或内网地址。', 400);
  }
  return parsed.toString();
}

async function signWebhookBody(body: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
  let hex = '';
  for (let i = 0; i < sig.length; i += 1) {
    hex += sig[i].toString(16).padStart(2, '0');
  }
  return `sha256=${hex}`;
}

export async function deliverWebhook(
  env: Env,
  params: {
    task: TaskResponse;
    webhookUrl: string;
    webhookSecret?: string | null;
    fetcher?: typeof fetch;
  }
): Promise<void> {
  const fetcher = params.fetcher ?? fetch;
  const event = params.task.status === 'completed' ? 'task.completed' : 'task.failed';
  const payload = JSON.stringify({ event, task: params.task });

  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': 'douyin-share-download-worker/1.0',
    'X-Douyin-Event': event,
    'X-Douyin-Task-Id': params.task.taskId,
  });

  if (params.webhookSecret) {
    headers.set('X-Webhook-Signature', await signWebhookBody(payload, params.webhookSecret));
  }

  let lastStatus: number | null = null;
  let lastError: string | null = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const resp = await fetcher(params.webhookUrl, {
        method: 'POST',
        headers,
        body: payload,
        signal: controller.signal,
      });
      lastStatus = resp.status;
      if (resp.ok) {
        await updateTaskWebhookResult(env.DB, {
          taskId: params.task.taskId,
          status: 'delivered',
          httpStatus: resp.status,
          error: null,
          nowIso: new Date().toISOString(),
        }).catch(() => {});
        return;
      }
      lastError = `Webhook returned HTTP ${resp.status}`;
      if (resp.status >= 400 && resp.status < 500) {
        break;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Webhook request failed';
    } finally {
      clearTimeout(timeout);
    }

    if (attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  await updateTaskWebhookResult(env.DB, {
    taskId: params.task.taskId,
    status: 'failed',
    httpStatus: lastStatus,
    error: lastError ?? 'Webhook delivery failed',
    nowIso: new Date().toISOString(),
  }).catch(() => {});
}

export async function runDownloadTask(
  env: Env,
  params: {
    taskId: string;
    sourceText: string;
    initialVideoId: string | null;
    baseUrl: string;
    forceRefresh: boolean;
    webhookUrl: string | null;
    webhookSecret: string | null;
    fetcher?: typeof fetch;
  }
): Promise<void> {
  const fetcher = params.fetcher ?? fetch;
  let resolvedVideoId = params.initialVideoId;

  try {
    await markTaskProcessing(env.DB, {
      taskId: params.taskId,
      videoId: resolvedVideoId,
      nowIso: new Date().toISOString(),
    });

    const videoId = resolvedVideoId ?? (await resolveVideoId(params.sourceText, env, fetcher));
    resolvedVideoId = videoId;

    if (!params.initialVideoId) {
      await markTaskProcessing(env.DB, {
        taskId: params.taskId,
        videoId,
        nowIso: new Date().toISOString(),
      });
    }

    const result = await prepareVideoForTask(env, {
      videoId,
      sourceText: params.sourceText,
      forceRefresh: params.forceRefresh,
      fetcher,
    });

    await markTaskCompleted(env.DB, {
      taskId: params.taskId,
      videoId: result.videoId,
      title: result.title,
      fileSize: result.fileSize,
      cached: result.cached,
      expiresAt: result.expiresAt,
      nowIso: new Date().toISOString(),
    });
  } catch (err) {
    const message = err instanceof AppError ? err.message : '异步解析任务执行失败，请稍后重试。';
    const status = err instanceof AppError ? err.status : 500;
    if (!(err instanceof AppError)) {
      console.error(`Unhandled async task error (${params.taskId}):`, err);
    }
    await markTaskFailed(env.DB, {
      taskId: params.taskId,
      videoId: resolvedVideoId,
      error: message,
      errorStatus: status,
      nowIso: new Date().toISOString(),
    }).catch((dbErr) => {
      console.error(`Failed to persist failed task state (${params.taskId}):`, dbErr);
    });
  }

  if (params.webhookUrl) {
    const latest = await getTaskRecord(env.DB, params.taskId).catch(() => null);
    if (latest) {
      await deliverWebhook(env, {
        task: rowToTaskResponse(latest, params.baseUrl),
        webhookUrl: params.webhookUrl,
        webhookSecret: params.webhookSecret,
        fetcher,
      });
    }
  }
}

export async function createTaskFromInput(
  input: {
    text: string;
    webhookUrl?: unknown;
    webhookSecret?: unknown;
    forceRefresh?: boolean;
  },
  env: Env,
  ctx: ExecutionContext,
  baseUrl: string,
  fetcher: typeof fetch = fetch
): Promise<{ status: number; body: TaskResponse }> {
  const text = input.text;
  const forceRefresh = input.forceRefresh === true;

  if (!text.trim()) {
    throw new AppError('请提供抖音视频分享文案、短链接、视频地址或视频 ID（text）。', 400);
  }
  if (text.length > 32 * 1024) {
    throw new AppError('提交内容过长。', 413);
  }

  const direct = extractDirectVideoId(text);
  if (!direct.videoId && !direct.shortUrl) {
    throw new AppError('请提供抖音视频分享文案、短链接、视频地址或视频 ID（text）。', 400);
  }

  const webhookUrl = validateWebhookUrl(input.webhookUrl);
  let webhookSecret: string | null = null;
  if (input.webhookSecret !== undefined && input.webhookSecret !== null && input.webhookSecret !== '') {
    if (typeof input.webhookSecret !== 'string' || input.webhookSecret.length > 256) {
      throw new AppError('webhookSecret 必须是长度不超过 256 的字符串。', 400);
    }
    webhookSecret = input.webhookSecret;
  }

  const taskId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  // Fast path: direct video ID already has a valid R2 cache entry.
  if (direct.videoId && !forceRefresh) {
    const hit = await findValidCachedVideo(env, direct.videoId);
    if (hit) {
      const row = await createTaskRecord(env.DB, {
        taskId,
        status: 'completed',
        sourceText: text,
        videoId: hit.videoId,
        title: hit.title,
        fileSize: hit.fileSize,
        cached: true,
        expiresAt: hit.expiresAt,
        webhookUrl,
        nowIso,
        completedAt: nowIso,
      });
      const responseBody = rowToTaskResponse(row, baseUrl);
      if (webhookUrl) {
        ctx.waitUntil(
          deliverWebhook(env, {
            task: responseBody,
            webhookUrl,
            webhookSecret,
            fetcher,
          })
        );
      }
      return { status: 200, body: responseBody };
    }
  }

  const row = await createTaskRecord(env.DB, {
    taskId,
    status: 'pending',
    sourceText: text,
    videoId: direct.videoId ?? null,
    webhookUrl,
    nowIso,
  });

  ctx.waitUntil(
    runDownloadTask(env, {
      taskId,
      sourceText: text,
      initialVideoId: direct.videoId ?? null,
      baseUrl,
      forceRefresh,
      webhookUrl,
      webhookSecret,
      fetcher,
    })
  );

  return { status: 202, body: rowToTaskResponse(row, baseUrl) };
}

export async function handleCreateTask(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  baseUrl: string,
  fetcher: typeof fetch = fetch
): Promise<{ status: number; body: TaskResponse }> {
  const contentType = request.headers.get('Content-Type') || '';
  let text = '';
  let webhookUrlRaw: unknown = null;
  let webhookSecretRaw: unknown = null;
  let forceRefresh = false;

  if (contentType.includes('application/json')) {
    const payload = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new AppError('请提供合法的 JSON 请求体。', 400);
    }
    text = typeof payload.text === 'string' ? payload.text : '';
    webhookUrlRaw = payload.webhookUrl;
    webhookSecretRaw = payload.webhookSecret;
    forceRefresh = payload.forceRefresh === true;
  } else {
    const form = await request.formData().catch(() => null);
    if (!form) {
      throw new AppError('请提供 JSON 或表单请求体。', 400);
    }
    text = String(form.get('text') || '');
    webhookUrlRaw = form.get('webhookUrl');
    webhookSecretRaw = form.get('webhookSecret');
    forceRefresh = String(form.get('forceRefresh') || '').toLowerCase() === 'true';
  }

  return createTaskFromInput(
    {
      text,
      webhookUrl: webhookUrlRaw,
      webhookSecret: webhookSecretRaw,
      forceRefresh,
    },
    env,
    ctx,
    baseUrl,
    fetcher
  );
}

export async function handleGetTask(
  taskId: string,
  env: Env,
  baseUrl: string
): Promise<TaskResponse> {
  if (!TASK_ID_RE.test(taskId)) {
    throw new AppError('无效的任务 ID。', 400);
  }
  const row = await getTaskRecord(env.DB, taskId);
  if (!row) {
    throw new AppError('任务不存在。', 404);
  }
  return rowToTaskResponse(row, baseUrl);
}

export async function handleListTasks(
  url: URL,
  env: Env,
  baseUrl: string
): Promise<{ items: TaskResponse[] }> {
  const limitRaw = Number(url.searchParams.get('limit') || '20');
  const offsetRaw = Number(url.searchParams.get('offset') || '0');
  const statusParam = url.searchParams.get('status');

  let statusFilter: TaskStatus | null = null;
  if (statusParam) {
    if (!VALID_TASK_STATUSES.has(statusParam as TaskStatus)) {
      throw new AppError('无效的任务状态筛选参数（支持 pending / processing / completed / failed）。', 400);
    }
    statusFilter = statusParam as TaskStatus;
  }

  const rows = await listTasks(env.DB, {
    limit: Number.isFinite(limitRaw) ? limitRaw : 20,
    offset: Number.isFinite(offsetRaw) ? offsetRaw : 0,
    status: statusFilter,
  });
  return {
    items: rows.map((row) => rowToTaskResponse(row, baseUrl)),
  };
}
