# 异步任务 API 文档

[English](API.md) | 简体中文

Cloudflare Worker 提供面向服务端集成的异步任务 API（`/api/v1/tasks`），避免其他服务在等待解析与视频转存时长时间阻塞连接，同时支持**轮询查询**与可选 **Webhook 回调**。

## 鉴权方式

当 Worker 配置了 `API_TOKEN` Secret 时，所有 `/api/v1/*` 接口必须携带以下任意一种请求头：

- `Authorization: Bearer <API_TOKEN>`
- `X-API-Key: <API_TOKEN>`

如果同时启用了网页端 `APP_PASSWORD`，携带有效 `API_TOKEN` 也可直接访问 `GET /videos/:videoId` 下载 MP4。若配置了 `API_TOKEN` 但未配置 `APP_PASSWORD`，网页端默认进入 Fail-Closed 保护（拒绝匿名访问），除非显式设置 `ALLOW_PUBLIC_WEB=true`。

## 接口列表

### 1. 创建异步下载任务

`POST /api/v1/tasks`

**请求体（`application/json`）**：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `text` | string | 是 | 抖音分享文案、短链（`v.douyin.com`）、视频页 URL 或纯 `videoId` |
| `webhookUrl` | string | 否 | 任务完成或失败时回调的公网 `https://` 地址（拒绝本机/内网地址） |
| `webhookSecret` | string | 否 | 可选密钥，设置后回调请求附带 `X-Webhook-Signature: sha256=<hmac-hex>`（不落库） |
| `forceRefresh` | boolean | 否 | 设为 `true` 时跳过 R2 缓存强制回源重新拉取（默认 `false`） |

**响应状态码**：

- `202 Accepted`：任务已入队并在后台异步解析并缓存至 R2。
- `200 OK`：传入直链/视频 ID 且命中未过期 R2 缓存时，直接返回已完成结果（`status: "completed"`）。
- `400 / 401 / 413`：参数无效、鉴权失败或提交内容超长。

**示例**：

```sh
curl -X POST "https://<你的域名>/api/v1/tasks" \
  -H "Authorization: Bearer <API_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "text": "复制打开抖音 https://v.douyin.com/xxxx/",
    "webhookUrl": "https://your-service.example.com/webhooks/douyin",
    "webhookSecret": "your-webhook-secret"
  }'
```

**响应示例**：

```json
{
  "taskId": "8f3c6a74-5f5a-4b10-91b7-08d0d6f49e11",
  "status": "pending",
  "statusUrl": "https://<你的域名>/api/v1/tasks/8f3c6a74-5f5a-4b10-91b7-08d0d6f49e11",
  "videoId": null,
  "title": null,
  "fileSize": null,
  "cached": false,
  "downloadUrl": null,
  "expiresAt": null,
  "error": null,
  "errorStatus": null,
  "webhook": {
    "url": "https://your-service.example.com/webhooks/douyin",
    "status": null,
    "httpStatus": null,
    "error": null
  },
  "createdAt": "2026-12-12T09:30:00.000Z",
  "updatedAt": "2026-12-12T09:30:00.000Z",
  "completedAt": null
}
```

### 2. 查询任务状态

`GET /api/v1/tasks/:taskId`

```sh
curl "https://<你的域名>/api/v1/tasks/<taskId>" \
  -H "Authorization: Bearer <API_TOKEN>"
```

状态枚举：`pending` → `processing` → `completed` / `failed`。

当 `status === "completed"` 时，响应中包含可直接下载的 `downloadUrl`（`https://<你的域名>/videos/<videoId>`）、`title`、`fileSize`、`cached` 与 `expiresAt`。

### 3. 查询任务列表

`GET /api/v1/tasks?limit=20&offset=0&status=completed`

- `limit`：1–100（默认 20）
- `offset`：偏移量（默认 0）
- `status`：可选筛选（`pending` / `processing` / `completed` / `failed`）

### 4. 下载视频文件

`GET /videos/:videoId`

支持 HTTP `Range` 分片下载；缓存命中时由 R2 直接零出口流量费分发（响应头 `X-Cache: HIT`）。

## Webhook 回调格式

任务进入终态（`completed` 或 `failed`）时，Worker 会向 `webhookUrl` 发送 `POST` 请求（超时 10 秒，遇网络错误或 5xx 自动重试一次）：

- 请求头：
  - `Content-Type: application/json; charset=utf-8`
  - `X-Douyin-Event`: `task.completed` 或 `task.failed`
  - `X-Douyin-Task-Id`: `<taskId>`
  - `X-Webhook-Signature`: `sha256=<HMAC-SHA256(body, webhookSecret)>`（仅当提交了 `webhookSecret`）
- 请求体：

```json
{
  "event": "task.completed",
  "task": {
    "taskId": "8f3c6a74-5f5a-4b10-91b7-08d0d6f49e11",
    "status": "completed",
    "statusUrl": "https://<你的域名>/api/v1/tasks/8f3c6a74-5f5a-4b10-91b7-08d0d6f49e11",
    "videoId": "7401234567890123456",
    "title": "视频标题",
    "fileSize": 4194304,
    "cached": true,
    "downloadUrl": "https://<你的域名>/videos/7401234567890123456",
    "expiresAt": "2026-12-13T09:30:05.000Z",
    "error": null,
    "errorStatus": null,
    "webhook": {
      "url": "https://your-service.example.com/webhooks/douyin",
      "status": null,
      "httpStatus": null,
      "error": null
    },
    "createdAt": "2026-12-12T09:30:00.000Z",
    "updatedAt": "2026-12-12T09:30:05.000Z",
    "completedAt": "2026-12-12T09:30:05.000Z"
  }
}
```

## AI Agent 接入（Remote MCP & Skill）

打开部署后的首页，在「**Agent 一键接入（MCP & Skill）**」卡片中可直接**一键复制**安装指令发给任意 AI Agent（Claude Code、Cursor、Codex、Antigravity、Windsurf、Cline、OpenClaw 等）。

### 1. Remote MCP Server（Streamable HTTP）

- **Endpoint**: `POST https://<你的域名>/mcp`
- **鉴权**: 与 `/api/v1/*` 一致（启用 `API_TOKEN` 时携带 `Authorization: Bearer <API_TOKEN>` 或 `X-API-Key: <API_TOKEN>`）
- **暴露工具**:
  - `download_douyin_video`：传入抖音分享文案 / `v.douyin.com` 短链 / 视频 URL / `videoId`，默认同步解析缓存并返回 `downloadUrl`、`filename` 与可直接落盘的 `curl` 命令；传 `async: true` 可改为异步入队。
  - `get_download_task`：按 `taskId` 查询异步任务状态。
  - `list_recent_downloads`：列出近期下载记录与缓存状态。
- **配置获取**: `GET /mcp.json` 返回标准 `mcpServers` JSON 配置。

### 2. Agent Skill（`SKILL.md`）

- **动态实例版**: `GET https://<你的域名>/skill.md`（加 `?download=1` 直接下载，自动带入当前域名与鉴权说明；独立 Python 源站也同样提供 `/skill.md`）。
- **仓库静态版**: [`skills/douyin-share-download/SKILL.md`](../skills/douyin-share-download/SKILL.md)。

