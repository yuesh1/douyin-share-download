export interface AgentSnippetOptions {
  baseUrl: string;
  apiTokenEnabled: boolean;
  cacheTtlHours: number;
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

export function buildMcpEndpointUrl(baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl)}/mcp`;
}

export function buildSkillEndpointUrl(baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl)}/skill.md`;
}

export function buildMcpConfigObject(options: {
  baseUrl: string;
  apiTokenEnabled: boolean;
}): Record<string, unknown> {
  const serverConfig: Record<string, unknown> = {
    type: 'http',
    url: buildMcpEndpointUrl(options.baseUrl),
  };

  if (options.apiTokenEnabled) {
    serverConfig.headers = {
      Authorization: 'Bearer <API_TOKEN>',
    };
  }

  return {
    mcpServers: {
      'douyin-share-download': serverConfig,
    },
  };
}

export function buildMcpConfigJson(options: {
  baseUrl: string;
  apiTokenEnabled: boolean;
}): string {
  return JSON.stringify(buildMcpConfigObject(options), null, 2);
}

export function buildMcpCliCommands(options: {
  baseUrl: string;
  apiTokenEnabled: boolean;
}): string {
  const mcpUrl = buildMcpEndpointUrl(options.baseUrl);
  const skillUrl = buildSkillEndpointUrl(options.baseUrl);

  const claudeCmd = options.apiTokenEnabled
    ? `claude mcp add --transport http douyin-share-download "${mcpUrl}" \\\n  --header "Authorization: Bearer <API_TOKEN>"`
    : `claude mcp add --transport http douyin-share-download "${mcpUrl}"`;

  const codexCmd = options.apiTokenEnabled
    ? `codex mcp add douyin-share-download --url "${mcpUrl}" \\\n  --bearer-token-env-var DOUYIN_API_TOKEN`
    : `codex mcp add douyin-share-download --url "${mcpUrl}"`;

  const curlSkillCmd = options.apiTokenEnabled
    ? `curl -fsSL -H "Authorization: Bearer <API_TOKEN>" "${skillUrl}" -o SKILL.md`
    : `curl -fsSL "${skillUrl}" -o SKILL.md`;

  return [
    '# Claude Code',
    claudeCmd,
    '',
    '# OpenAI Codex CLI',
    codexCmd,
    '',
    '# 直接拉取 SKILL.md',
    curlSkillCmd,
  ].join('\n');
}

export function buildSkillMarkdown(options: AgentSnippetOptions): string {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const mcpUrl = buildMcpEndpointUrl(baseUrl);
  const authNote = options.apiTokenEnabled
    ? 'This server requires an API token via `Authorization: Bearer <API_TOKEN>` (or `X-API-Key: <API_TOKEN>`). Read it from `$DOUYIN_API_TOKEN` if set, or use the configured token `<API_TOKEN>`.'
    : 'This server does not require an API token for `/api/v1/*` or `/videos/*` requests.';

  const authCurlBlock = options.apiTokenEnabled
    ? `AUTH_TOKEN="\${DOUYIN_API_TOKEN:-<API_TOKEN>}"
AUTH_ARGS=(-H "Authorization: Bearer \${AUTH_TOKEN}")`
    : `AUTH_ARGS=()`;

  return `---
name: douyin-share-download
description: Download Douyin (抖音) videos as MP4 files whenever the user sends a Douyin share text, v.douyin.com short link, douyin.com/video URL, or Douyin video ID.
---

# Douyin Video Downloader Skill

Use this skill whenever the user provides a Douyin share message, short link (\`https://v.douyin.com/...\`), video page URL (\`https://www.douyin.com/video/...\`), or Douyin video ID and asks to download, save, or fetch the video.

## Service Configuration

- **Base URL**: \`${baseUrl}\`
- **Async Task API**: \`POST ${baseUrl}/api/v1/tasks\`
- **Remote MCP Endpoint**: \`${mcpUrl}\`
- **Cache Retention**: ${options.cacheTtlHours} hours on Cloudflare R2
- **Authentication**: ${authNote}

## Preferred Workflow

1. **If the \`douyin-share-download\` MCP server is available**:
   - Call the \`download_douyin_video\` tool with \`{ "text": "<user's full share text or URL>" }\`.
   - It resolves the video, caches the MP4, and returns \`downloadUrl\`, \`title\`, \`filename\`, and \`downloadCommand\`.
   - If the user wants the video saved locally on disk, download \`downloadUrl\` using \`curl -fL\` into the user's requested directory (default: current working directory).
   - Report the saved local file path, title, file size, and direct \`downloadUrl\`.

2. **Using HTTP / Shell directly (works in any Agent with terminal access)**:
   Run the following shell snippet (pass the raw Douyin share text via \`DOUYIN_TEXT\` and optional output directory via \`OUT_DIR\`):

\`\`\`bash
set -euo pipefail

BASE_URL="${baseUrl}"
DOUYIN_TEXT='<paste user share text or link here>'
OUT_DIR="\${OUT_DIR:-.}"
${authCurlBlock}

PAYLOAD=$(DOUYIN_TEXT="$DOUYIN_TEXT" python3 -c 'import json, os; print(json.dumps({"text": os.environ["DOUYIN_TEXT"]}))')

TASK_JSON=$(curl -fsS -X POST "\${BASE_URL}/api/v1/tasks" \\
  \${AUTH_ARGS[@]+"\"\${AUTH_ARGS[@]}\""} \\
  -H "Content-Type: application/json" \\
  -d "$PAYLOAD")

TASK_ID=$(python3 -c 'import json, sys; print(json.loads(sys.argv[1]).get("taskId", ""))' "$TASK_JSON")
STATUS=$(python3 -c 'import json, sys; print(json.loads(sys.argv[1]).get("status", ""))' "$TASK_JSON")

while [ "$STATUS" = "pending" ] || [ "$STATUS" = "processing" ]; do
  sleep 2
  TASK_JSON=$(curl -fsS "\${BASE_URL}/api/v1/tasks/\${TASK_ID}" \${AUTH_ARGS[@]+"\"\${AUTH_ARGS[@]}\""})
  STATUS=$(python3 -c 'import json, sys; print(json.loads(sys.argv[1]).get("status", ""))' "$TASK_JSON")
done

if [ "$STATUS" != "completed" ]; then
  echo "Download failed: $TASK_JSON" >&2
  exit 1
fi

DOWNLOAD_URL=$(python3 -c 'import json, sys; print(json.loads(sys.argv[1])["downloadUrl"])' "$TASK_JSON")
FILENAME=$(python3 -c '
import json, re, sys
data = json.loads(sys.argv[1])
vid = data["videoId"]
title = re.sub(r"[\\x00-\\x1f\\x7f/\\\\:*?\"<>|]", "", (data.get("title") or "douyin")).strip()[:60] or "douyin"
print(f"{title}-{vid}.mp4")
' "$TASK_JSON")

mkdir -p "$OUT_DIR"
OUT_PATH="\${OUT_DIR%/}/\${FILENAME}"
curl -fL \${AUTH_ARGS[@]+"\"\${AUTH_ARGS[@]}\""} -o "$OUT_PATH" "$DOWNLOAD_URL"
echo "Saved: $OUT_PATH"
\`\`\`

## Notes

- Always pass the user's raw share text verbatim; the server extracts \`v.douyin.com\` short links and video IDs automatically.
- Only public single-video Douyin posts are supported (photo albums, livestreams, and login-gated videos are not supported).
- If the user did not specify an output path, save the MP4 into the current working directory and return the full file path and direct download URL.
`;
}

export function buildSkillInstallPrompt(options: AgentSnippetOptions): string {
  const skillMd = buildSkillMarkdown(options);
  return [
    '请帮我安装下面这个抖音视频下载 Skill（名称：`douyin-share-download`）：',
    '',
    '1. 将下方完整的 `SKILL.md` 内容保存到你当前环境对应的 Skill 目录中（例如 `~/.claude/skills/douyin-share-download/SKILL.md`、`~/.agents/skills/douyin-share-download/SKILL.md`、`.cursor/skills/douyin-share-download/SKILL.md` 或你所使用的 Agent 的标准 skills 目录）。',
    options.apiTokenEnabled
      ? '2. 注意：此服务已启用 `API_TOKEN` 鉴权。如果下方配置里仍是 `<API_TOKEN>` 占位符，请提醒我补充真实 Token 或设置环境变量 `DOUYIN_API_TOKEN`。'
      : '2. 此服务无需额外配置 Token，保存后即可直接使用。',
    '3. 安装完成后告诉我安装路径。从现在起，只要我发给你抖音的分享文案或链接，你就自动帮我解析并下载 MP4 视频。',
    '',
    '以下是完整的 `SKILL.md` 文件内容：',
    '',
    '````markdown',
    skillMd.trimEnd(),
    '````',
  ].join('\n');
}

export function buildMcpInstallPrompt(options: {
  baseUrl: string;
  apiTokenEnabled: boolean;
}): string {
  const mcpUrl = buildMcpEndpointUrl(options.baseUrl);
  const mcpJson = buildMcpConfigJson(options);
  const cliCmds = buildMcpCliCommands(options);

  return [
    '请帮我接入这个远程抖音视频下载 MCP Server（名称：`douyin-share-download`，协议：Streamable HTTP）：',
    '',
    `- **MCP Endpoint**: \`${mcpUrl}\``,
    options.apiTokenEnabled
      ? '- **鉴权请求头**: `Authorization: Bearer <API_TOKEN>`（如尚未替换 `<API_TOKEN>`，请向我索取或读取环境变量 `DOUYIN_API_TOKEN`）'
      : '- **鉴权方式**: 当前开放调用，无需额外请求头',
    '',
    '请按你当前所处 Agent 平台的规范完成配置（例如写入 MCP 配置文件，或执行对应的 CLI 添加命令）：',
    '',
    '### 标准 MCP JSON 配置（适用于 Cursor / Claude Desktop / Windsurf / Cline / Antigravity / Cherry Studio 等）',
    '```json',
    mcpJson,
    '```',
    '',
    '### CLI 快捷命令（如支持）',
    '```sh',
    cliCmds,
    '```',
    '',
    '配置完成后请验证工具列表（应包含 `download_douyin_video`、`get_download_task`、`list_recent_downloads`）。以后只要我发抖音分享文案或链接给你，请直接调用 `download_douyin_video` 解析；如果我需要保存到本地，请顺便执行返回的 `downloadCommand` 把 MP4 下载到当前目录。',
  ].join('\n');
}

export function buildUniversalInstallPrompt(options: AgentSnippetOptions): string {
  const mcpUrl = buildMcpEndpointUrl(options.baseUrl);
  const mcpJson = buildMcpConfigJson(options);
  const skillMd = buildSkillMarkdown(options);

  return [
    '请帮我安装「抖音视频下载」能力（`douyin-share-download`），以后只要我发抖音分享文案或链接给你，你就能自动帮我下载 MP4 视频：',
    '',
    '### 安装步骤（根据你自身支持的能力自动选择，也可以两种都装）',
    '1. **如果你支持 Remote HTTP MCP**：添加远程 MCP Server `douyin-share-download`（URL: `' + mcpUrl + '`），配置如下：',
    '```json',
    mcpJson,
    '```',
    '2. **如果你支持 Agent Skills（或本地终端命令）**：将下方的 `SKILL.md` 保存到你的标准 skills 目录（如 `~/.claude/skills/douyin-share-download/SKILL.md`、`~/.agents/skills/douyin-share-download/SKILL.md`、`.cursor/skills/douyin-share-download/SKILL.md` 等）：',
    '````markdown',
    skillMd.trimEnd(),
    '````',
    options.apiTokenEnabled
      ? '3. **鉴权提示**：服务已启用 `API_TOKEN`。若配置中仍为 `<API_TOKEN>`，请提醒我提供真实 Token 或读取环境变量 `DOUYIN_API_TOKEN`。'
      : '3. **鉴权提示**：当前服务免 Token，配置完成后即可直接使用。',
    '4. 安装完成后告诉我已启用了哪种方式（MCP / Skill）。从现在起，只要我发抖音分享链接，请自动解析并把 MP4 下载给我。',
  ].join('\n');
}
