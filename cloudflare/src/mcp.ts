import { isApiAuthorized, isApiTokenEnabled } from './auth';
import { prepareVideoForTask } from './cache';
import { listDownloads, rowToHistoryItem } from './db';
import { resolveVideoId, sanitizeTitle } from './douyin';
import { createTaskFromInput, handleGetTask } from './tasks';
import { AppError, type Env } from './types';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

const MCP_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, X-API-Key, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
};

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'download_douyin_video',
    description:
      'Parse a Douyin share message, v.douyin.com short link, douyin.com/video URL, or video ID, fetch and cache the MP4, and return a direct downloadUrl plus a ready-to-run curl command to save the video locally. By default runs synchronously and returns the ready downloadUrl immediately; pass async=true to enqueue a background task and poll with get_download_task.',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Raw Douyin share text, v.douyin.com short URL, video URL, or numeric video ID.',
        },
        forceRefresh: {
          type: 'boolean',
          description: 'Skip R2 cache and re-fetch from origin (default: false).',
          default: false,
        },
        async: {
          type: 'boolean',
          description: 'Return immediately with a taskId instead of waiting for origin fetch (default: false).',
          default: false,
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'get_download_task',
    description:
      'Check the status of an asynchronous Douyin download task (pending, processing, completed, or failed) and retrieve downloadUrl once completed.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: 'Task ID returned by download_douyin_video (async=true) or POST /api/v1/tasks.',
        },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: 'list_recent_downloads',
    description: 'List recently downloaded Douyin videos with their cache status and direct download URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          description: 'Maximum number of records to return (1-50, default 10).',
          minimum: 1,
          maximum: 50,
          default: 10,
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
];

function mcpJsonResponse(body: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(MCP_CORS_HEADERS);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'private, no-store');
  if (extraHeaders) {
    new Headers(extraHeaders).forEach((value, key) => headers.set(key, value));
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse {
  const error: JsonRpcResponse['error'] = { code, message };
  if (data !== undefined) {
    error.data = data;
  }
  return { jsonrpc: '2.0', id, error };
}

function shellDoubleQuote(value: string): string {
  return value.replace(/(["\\$`])/g, '\\$1');
}

function buildDownloadFilename(title: string, videoId: string): string {
  const safe = sanitizeTitle(title) || 'douyin';
  return `${safe}-${videoId}.mp4`;
}

function buildDownloadCurlCommand(downloadUrl: string, filename: string, authRequired: boolean): string {
  const safeFile = shellDoubleQuote(filename);
  const safeUrl = shellDoubleQuote(downloadUrl);
  if (authRequired) {
    return `curl -fL -H "Authorization: Bearer \${DOUYIN_API_TOKEN:-<API_TOKEN>}" -o "${safeFile}" "${safeUrl}"`;
  }
  return `curl -fL -o "${safeFile}" "${safeUrl}"`;
}

async function executeToolCall(
  name: string,
  args: Record<string, unknown>,
  env: Env,
  ctx: ExecutionContext,
  baseUrl: string,
  fetcher: typeof fetch
): Promise<{ content: Array<{ type: 'text'; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean }> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const authRequired = isApiTokenEnabled(env);

  try {
    if (name === 'download_douyin_video') {
      const text = typeof args.text === 'string' ? args.text : '';
      const forceRefresh = args.forceRefresh === true;
      const isAsync = args.async === true;

      if (!text.trim()) {
        throw new AppError('请提供抖音视频分享文案、短链接、视频地址或视频 ID（text）。', 400);
      }

      if (isAsync) {
        const { body } = await createTaskFromInput(
          { text, forceRefresh },
          env,
          ctx,
          cleanBase,
          fetcher
        );
        const filename = body.videoId
          ? buildDownloadFilename(body.title || '抖音视频', body.videoId)
          : null;
        const downloadCommand =
          body.downloadUrl && filename
            ? buildDownloadCurlCommand(body.downloadUrl, filename, authRequired)
            : null;
        const payload = {
          ...body,
          filename,
          authRequired,
          downloadCommand,
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
        };
      }

      const videoId = await resolveVideoId(text, env, fetcher);
      const prepared = await prepareVideoForTask(env, {
        videoId,
        sourceText: text,
        forceRefresh,
        fetcher,
      });

      const downloadUrl = `${cleanBase}/videos/${prepared.videoId}`;
      const filename = buildDownloadFilename(prepared.title, prepared.videoId);
      const downloadCommand = buildDownloadCurlCommand(downloadUrl, filename, authRequired);

      const payload = {
        status: 'completed',
        videoId: prepared.videoId,
        title: prepared.title,
        filename,
        fileSize: prepared.fileSize,
        cached: prepared.cached,
        expiresAt: prepared.expiresAt,
        downloadUrl,
        authRequired,
        downloadCommand,
      };

      const summaryLines = [
        `抖音视频已准备就绪：${prepared.title}`,
        `- videoId: ${prepared.videoId}`,
        `- filename: ${filename}`,
        `- fileSize: ${prepared.fileSize ?? 'unknown'}`,
        `- cached: ${prepared.cached}`,
        `- downloadUrl: ${downloadUrl}`,
        `- downloadCommand: ${downloadCommand}`,
        '',
        JSON.stringify(payload, null, 2),
      ];

      return {
        content: [{ type: 'text', text: summaryLines.join('\n') }],
        structuredContent: payload,
      };
    }

    if (name === 'get_download_task') {
      const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : '';
      if (!taskId) {
        throw new AppError('请提供有效的 taskId。', 400);
      }
      const task = await handleGetTask(taskId, env, cleanBase);
      const filename =
        task.videoId && task.status === 'completed'
          ? buildDownloadFilename(task.title || '抖音视频', task.videoId)
          : null;
      const downloadCommand =
        task.downloadUrl && filename
          ? buildDownloadCurlCommand(task.downloadUrl, filename, authRequired)
          : null;
      const payload = {
        ...task,
        filename,
        authRequired,
        downloadCommand,
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      };
    }

    if (name === 'list_recent_downloads') {
      const rawLimit = typeof args.limit === 'number' ? Math.trunc(args.limit) : 10;
      const limit = Math.max(1, Math.min(50, Number.isFinite(rawLimit) ? rawLimit : 10));
      const rows = await listDownloads(env.DB, limit, 0);
      const nowMs = Date.now();
      const items = rows.map((row) => {
        const item = rowToHistoryItem(row, nowMs);
        return {
          ...item,
          downloadUrl: `${cleanBase}${item.downloadUrl}`,
        };
      });
      const payload = { items, count: items.length };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      };
    }

    return {
      content: [{ type: 'text', text: `Unknown tool: ${name}` }],
      isError: true,
    };
  } catch (err) {
    const message =
      err instanceof AppError ? err.message : '执行抖音视频下载工具时发生错误，请稍后重试。';
    return {
      content: [{ type: 'text', text: message }],
      isError: true,
    };
  }
}

async function processRpcMessage(
  msg: JsonRpcRequest,
  env: Env,
  ctx: ExecutionContext,
  baseUrl: string,
  fetcher: typeof fetch
): Promise<JsonRpcResponse | null> {
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const id = hasId ? (msg.id as string | number | null) : null;

  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return jsonRpcError(id, -32600, 'Invalid Request: expected JSON-RPC 2.0 object with string method.');
  }

  // Notifications have no id and expect no JSON-RPC response body.
  if (!hasId) {
    return null;
  }

  const params =
    msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
      ? (msg.params as Record<string, unknown>)
      : {};

  switch (msg.method) {
    case 'initialize': {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'douyin-share-download',
            version: '1.0.0',
          },
          instructions:
            'Whenever the user shares a Douyin link or share text, call download_douyin_video to resolve and cache the MP4, then return downloadUrl or run downloadCommand to save it locally.',
        },
      };
    }

    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };

    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };

    case 'tools/call': {
      const toolName = typeof params.name === 'string' ? params.name : '';
      if (!toolName) {
        return jsonRpcError(id, -32602, 'Invalid params: missing tool name.');
      }
      const known = MCP_TOOLS.some((t) => t.name === toolName);
      if (!known) {
        return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
      }
      const toolArgs =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const result = await executeToolCall(toolName, toolArgs, env, ctx, baseUrl, fetcher);
      return { jsonrpc: '2.0', id, result };
    }

    case 'resources/list':
      return { jsonrpc: '2.0', id, result: { resources: [] } };

    case 'prompts/list':
      return { jsonrpc: '2.0', id, result: { prompts: [] } };

    default:
      return jsonRpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}

export async function handleMcpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  baseUrl: string,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
  }

  if (!(await isApiAuthorized(request, env))) {
    return mcpJsonResponse(
      {
        error: 'MCP 鉴权失败，请提供有效的 Authorization: Bearer <API_TOKEN> 或 X-API-Key。',
      },
      401
    );
  }

  if (request.method === 'DELETE') {
    return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
  }

  if (request.method === 'GET') {
    return mcpJsonResponse(
      {
        error: 'This MCP endpoint uses Streamable HTTP via POST /mcp.',
      },
      405,
      { Allow: 'POST, DELETE, OPTIONS' }
    );
  }

  if (request.method !== 'POST') {
    return mcpJsonResponse({ error: '不支持的请求方法。' }, 405, {
      Allow: 'POST, DELETE, OPTIONS',
    });
  }

  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return mcpJsonResponse(jsonRpcError(null, -32700, 'Parse error: invalid JSON body.'), 400);
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return mcpJsonResponse(jsonRpcError(null, -32600, 'Invalid Request: empty JSON-RPC batch.'), 400);
    }
    const responses: JsonRpcResponse[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        responses.push(jsonRpcError(null, -32600, 'Invalid Request in batch.'));
        continue;
      }
      const res = await processRpcMessage(item as JsonRpcRequest, env, ctx, baseUrl, fetcher);
      if (res) {
        responses.push(res);
      }
    }
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: MCP_CORS_HEADERS });
    }
    return mcpJsonResponse(responses, 200);
  }

  if (!parsed || typeof parsed !== 'object') {
    return mcpJsonResponse(jsonRpcError(null, -32600, 'Invalid Request: expected JSON object.'), 400);
  }

  const response = await processRpcMessage(parsed as JsonRpcRequest, env, ctx, baseUrl, fetcher);
  if (!response) {
    return new Response(null, { status: 202, headers: MCP_CORS_HEADERS });
  }
  return mcpJsonResponse(response, 200);
}
