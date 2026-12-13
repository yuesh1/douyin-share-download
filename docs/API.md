# Async Task API Reference

English | [简体中文](API.zh-CN.md)

The Cloudflare Worker exposes an asynchronous task API (`/api/v1/tasks`) for backend-to-backend integration so callers do not have to hold an HTTP connection open while the origin resolves and caches MP4 files. Both **polling** and optional **webhook callbacks** are supported.

## Authentication

When the `API_TOKEN` Worker secret is configured, all `/api/v1/*` endpoints require either header:

- `Authorization: Bearer <API_TOKEN>`
- `X-API-Key: <API_TOKEN>`

If web passcode protection (`APP_PASSWORD`) is also enabled, a valid `API_TOKEN` grants access to `GET /videos/:videoId` as well. If `API_TOKEN` is set without `APP_PASSWORD`, web routes fail closed (HTTP 401 for anonymous requests) unless `ALLOW_PUBLIC_WEB=true` is explicitly configured.

## Endpoints

### 1. Create Async Task

`POST /api/v1/tasks`

**Request Body (`application/json`)**:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `text` | string | Yes | Douyin share text, short link (`v.douyin.com`), video page URL, or numeric `videoId` |
| `webhookUrl` | string | No | Public `https://` callback URL invoked on completion or failure (private/loopback hosts rejected) |
| `webhookSecret` | string | No | Optional HMAC-SHA256 signing secret for `X-Webhook-Signature` (kept in memory only, never persisted in D1) |
| `forceRefresh` | boolean | No | Skip existing R2 cache and re-fetch from origin when `true` (default `false`) |

**Status Codes**:

- `202 Accepted`: Task queued and running asynchronously in the background.
- `200 OK`: Fast-path cache hit when a direct video ID already has a valid R2 cache entry (`status: "completed"`).
- `400 / 401 / 413`: Invalid payload, unauthorized, or payload too large.

```sh
curl -X POST "https://<your-domain>/api/v1/tasks" \
  -H "Authorization: Bearer <API_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "text": "https://v.douyin.com/xxxx/",
    "webhookUrl": "https://your-service.example.com/webhooks/douyin",
    "webhookSecret": "your-webhook-secret"
  }'
```

### 2. Get Task Status

`GET /api/v1/tasks/:taskId`

Task lifecycle: `pending` → `processing` → `completed` | `failed`.

When `status === "completed"`, `downloadUrl` (`https://<your-domain>/videos/<videoId>`), `title`, `fileSize`, `cached`, and `expiresAt` are populated.

### 3. List Tasks

`GET /api/v1/tasks?limit=20&offset=0&status=completed`

- `limit`: 1–100 (default 20)
- `offset`: pagination offset (default 0)
- `status`: optional filter (`pending` | `processing` | `completed` | `failed`)

### 4. Download Video

`GET /videos/:videoId`

Supports HTTP `Range` requests and serves directly from R2 cache (`X-Cache: HIT`) when cached.

## Webhook Payload

When a task finishes (`completed` or `failed`), the Worker sends a `POST` request to `webhookUrl` (10s timeout, 1 automatic retry on network error or HTTP 5xx):

- Headers:
  - `Content-Type: application/json; charset=utf-8`
  - `X-Douyin-Event`: `task.completed` or `task.failed`
  - `X-Douyin-Task-Id`: `<taskId>`
  - `X-Webhook-Signature`: `sha256=<HMAC-SHA256(body, webhookSecret)>` (only when `webhookSecret` was supplied)
- Body: `{"event": "task.completed" | "task.failed", "task": { ...TaskResponse }}`

## AI Agent Integration (Remote MCP & Skill)

Open the deployed home page and use the **Agent One-Click Setup (MCP & Skill)** card to copy a ready-to-paste installation prompt for any AI Agent (Claude Code, Cursor, Codex, Antigravity, Windsurf, Cline, OpenClaw, etc.).

### 1. Remote MCP Server (Streamable HTTP)

- **Endpoint**: `POST https://<your-domain>/mcp`
- **Authentication**: Same as `/api/v1/*` (`Authorization: Bearer <API_TOKEN>` or `X-API-Key: <API_TOKEN>` when `API_TOKEN` is set)
- **Tools**:
  - `download_douyin_video`: Accepts raw Douyin share text, `v.douyin.com` short link, video URL, or `videoId`. Resolves & caches the MP4 and returns `downloadUrl`, `filename`, and a ready-to-run `curl` command (`async: true` queues a background task instead).
  - `get_download_task`: Polls an async task by `taskId`.
  - `list_recent_downloads`: Lists recent download history and cache status.
- **Config JSON**: `GET /mcp.json` returns a standard `mcpServers` JSON snippet.

### 2. Agent Skill (`SKILL.md`)

- **Dynamic per-instance skill**: `GET https://<your-domain>/skill.md` (add `?download=1` to download as a file; also available on the standalone Python origin).
- **Repository skill**: [`skills/douyin-share-download/SKILL.md`](../skills/douyin-share-download/SKILL.md).

