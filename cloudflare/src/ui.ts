import {
  buildMcpCliCommands,
  buildMcpConfigJson,
  buildMcpEndpointUrl,
  buildMcpInstallPrompt,
  buildSkillEndpointUrl,
  buildSkillInstallPrompt,
  buildSkillMarkdown,
  buildUniversalInstallPrompt,
} from './agent';

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BASE_CSS = `
* { box-sizing: border-box }
body { margin: 0; color: #162d28; background: #f5f4ef; font: 16px/1.6 'DM Sans', system-ui, sans-serif }
main { width: min(100% - 32px, 720px); margin: clamp(28px, 8vh, 88px) auto 64px }
header { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 24px }
.brand { display: flex; align-items: center; gap: 14px }
.mark { flex: none; width: 48px; height: 48px; border-radius: 14px; display: grid; place-items: center; color: #bfeea2; background: #173d33; font: bold 28px/1 system-ui }
h1 { font-size: clamp(26px, 5vw, 38px); line-height: 1.2; margin: 0; letter-spacing: -.03em }
h2 { font-size: 20px; margin: 0; letter-spacing: -.02em }
.card { background: #fff; border: 1px solid #d5dcd2; border-radius: 20px; padding: clamp(20px, 4vw, 32px); box-shadow: 0 8px 25px #203a2510 }
.card + .card { margin-top: 20px }
label { display: block; font-size: 17px; font-weight: 650 }
.hint { color: #4c6158; margin: 4px 0 16px; font-size: 14px }
textarea, input[type="password"], input[type="text"] { display: block; width: 100%; padding: 13px 15px; border: 1px solid #aebcb0; border-radius: 10px; background: #fafbf8; font: inherit; color: inherit }
textarea { min-height: 132px; resize: vertical }
textarea::placeholder, input::placeholder { color: #607469 }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-top: 18px }
button, .btn { display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 10px; background: #174e3b; color: #fff; font: inherit; font-weight: 650; padding: 11px 22px; cursor: pointer; text-decoration: none }
button:hover, .btn:hover { background: #0d3b2c }
.btn-secondary { background: #edf1ec; color: #1d3b32; font-weight: 600; padding: 8px 14px; font-size: 14px }
.btn-secondary:hover { background: #dfe7de }
.btn-danger { background: #f8eceb; color: #8c2620; font-weight: 600; padding: 8px 12px; font-size: 14px }
.btn-danger:hover { background: #f1dad8 }
.btn-small { padding: 7px 13px; font-size: 14px }
:focus-visible { outline: 3px solid #50825d; outline-offset: 3px }
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px }
.sub { color: #4c6158; font-size: 13px; margin: 2px 0 0 }
.list { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px }
.item { border: 1px solid #e1e6df; border-radius: 14px; padding: 14px 16px; background: #fafbf8; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px }
.item-info { min-width: 0; flex: 1 1 260px }
.item-title { font-weight: 650; word-break: break-word; margin: 0 0 4px }
.item-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; font-size: 13px; color: #4c6158 }
.badge { display: inline-flex; align-items: center; border-radius: 999px; padding: 2px 9px; font-size: 12px; font-weight: 650 }
.badge-cached { background: #dcf3e2; color: #14532d }
.badge-expired { background: #ecefe9; color: #52635b }
.item-actions { display: flex; flex-wrap: wrap; gap: 8px }
.empty { color: #5b6e64; font-size: 14px; margin: 8px 0 0 }
.error-banner { margin: 0 0 16px; padding: 11px 14px; border-radius: 10px; background: #fdf0ef; border: 1px solid #f0c2be; color: #8c2620; font-size: 14px }
.warn-banner { margin: 0 0 14px; padding: 10px 13px; border-radius: 10px; background: #fdf6e3; border: 1px solid #ebd7a5; color: #6e4607; font-size: 13px }
.api-status-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-bottom: 16px }
.stat-box { border: 1px solid #e1e6df; border-radius: 12px; padding: 11px 13px; background: #fafbf8 }
.stat-label { font-size: 12px; color: #5b6e64; margin: 0 0 4px }
.stat-val { font-size: 14px; font-weight: 650; margin: 0; word-break: break-all; display: flex; flex-wrap: wrap; align-items: center; gap: 6px }
.ep-list { list-style: none; padding: 0; margin: 0 0 16px; display: grid; gap: 8px }
.ep-item { border: 1px solid #e1e6df; border-radius: 12px; padding: 10px 13px; background: #fafbf8; display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 10px; font-size: 14px }
.method { display: inline-flex; align-items: center; justify-content: center; min-width: 52px; padding: 2px 7px; border-radius: 6px; font: 700 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .02em }
.method-post { background: #174e3b; color: #d8f5c7 }
.method-get { background: #e3ece5; color: #173d33 }
.ep-path { font: 600 13px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: #162d28 }
.ep-desc { color: #4c6158; font-size: 13px }
.quick-copy-row { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 14px }
.token-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 14px; padding: 10px 12px; border: 1px solid #e1e6df; border-radius: 12px; background: #fafbf8 }
.token-bar input { flex: 1 1 220px; padding: 8px 11px; font-size: 13px; background: #fff }
.code-tabs { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px }
.tab-group { display: flex; flex-wrap: wrap; gap: 6px }
.tab-btn { background: #edf1ec; color: #1d3b32; font-size: 13px; font-weight: 600; padding: 6px 12px; border-radius: 8px }
.tab-btn:hover { background: #dfe7de }
.tab-btn.active { background: #174e3b; color: #fff }
.code-block { margin: 0; padding: 14px 16px; border-radius: 12px; background: #132822; color: #e8f1eb; font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-x: auto; white-space: pre }
.code-block-scroll { max-height: 320px; overflow: auto; white-space: pre-wrap; word-break: break-word }
.badge-warn { background: #fdf3dc; color: #7c4a03 }
@media(max-width: 540px) {
  .primary-submit { width: 100% }
  .item-actions { width: 100% }
  .item-actions > * { flex: 1 1 auto }
  .quick-copy-row > * { flex: 1 1 auto }
}
`;

export function renderHomePage(options: {
  authEnabled: boolean;
  apiTokenEnabled: boolean;
  originConfigured: boolean;
  baseUrl: string;
  cacheTtlHours: number;
  maxCacheMb: number;
}): string {
  const logoutHtml = options.authEnabled
    ? `<form action="/logout" method="post" style="margin:0"><button type="submit" class="btn-secondary">退出登录</button></form>`
    : '';
  const cleanBaseUrl = options.baseUrl.replace(/\/+$/, '');
  const safeBaseUrl = escapeHtml(cleanBaseUrl);
  const safeMcpUrl = escapeHtml(buildMcpEndpointUrl(cleanBaseUrl));
  const safeSkillUrl = escapeHtml(buildSkillEndpointUrl(cleanBaseUrl));

  const agentOpts = {
    baseUrl: cleanBaseUrl,
    apiTokenEnabled: options.apiTokenEnabled,
    cacheTtlHours: options.cacheTtlHours,
  };
  const universalPrompt = escapeHtml(buildUniversalInstallPrompt(agentOpts));
  const skillInstallPrompt = escapeHtml(buildSkillInstallPrompt(agentOpts));
  const skillMarkdown = escapeHtml(buildSkillMarkdown(agentOpts));
  const mcpInstallPrompt = escapeHtml(buildMcpInstallPrompt(agentOpts));
  const mcpConfigJson = escapeHtml(buildMcpConfigJson(agentOpts));
  const mcpCliCommands = escapeHtml(buildMcpCliCommands(agentOpts));

  const agentAuthWarnHtml =
    options.authEnabled && !options.apiTokenEnabled
      ? `<p class="warn-banner">提示：当前已开启网页访问口令（<code>APP_PASSWORD</code>），但未配置 <code>API_TOKEN</code>。如需外部 Agent 访问 <code>/mcp</code> 或 <code>/api/v1/tasks</code>，请先执行 <code>wrangler secret put API_TOKEN</code>。</p>`
      : '';

  const agentTokenBarHtml = options.apiTokenEnabled
    ? `<div class="token-bar">
    <input id="agent-token-input" type="password" autocomplete="off" spellcheck="false" placeholder="可选：填入 API_TOKEN，自动填充到下方复制内容（仅浏览器本地生效，不会上传）" aria-label="可选填入 API_TOKEN">
    <button type="button" id="agent-token-toggle" class="btn-secondary btn-small">显示</button>
    <button type="button" id="agent-token-clear" class="btn-secondary btn-small">清空</button>
  </div>`
    : '';

  const apiAuthBadge = options.apiTokenEnabled
    ? `<span class="badge badge-cached">已启用 API_TOKEN</span>`
    : `<span class="badge badge-warn">未配置 API_TOKEN</span>`;
  const originBadge = options.originConfigured
    ? `<span class="badge badge-cached">已连接回源</span>`
    : `<span class="badge badge-warn">未配置 ORIGIN_URL</span>`;
  const authHeaderLine = options.apiTokenEnabled
    ? `  -H "Authorization: Bearer &lt;API_TOKEN&gt;" \\\n`
    : '';
  const pollAuthHeaderLine = options.apiTokenEnabled
    ? ` \\\n  -H "X-API-Key: &lt;API_TOKEN&gt;"`
    : '';

  const createSnippet = `curl -X POST "${safeBaseUrl}/api/v1/tasks" \\
${authHeaderLine}  -H "Content-Type: application/json" \\
  -d '{
    "text": "复制打开抖音 https://v.douyin.com/xxxx/",
    "webhookUrl": "https://your-service.example.com/webhooks/douyin",
    "webhookSecret": "optional-hmac-secret"
  }'`;

  const pollSnippet = `# 1. 轮询任务状态（pending -> processing -> completed / failed）
curl "${safeBaseUrl}/api/v1/tasks/&lt;taskId&gt;"${pollAuthHeaderLine}

# 2. 完成后直接下载 MP4（支持 HTTP Range 分片）
curl -L -o video.mp4 "${safeBaseUrl}/videos/&lt;videoId&gt;"`;

  const webhookSnippet = `POST https://your-service.example.com/webhooks/douyin
X-Douyin-Event: task.completed
X-Douyin-Task-Id: &lt;taskId&gt;
X-Webhook-Signature: sha256=&lt;HMAC-SHA256-hex&gt;

{
  "event": "task.completed",
  "task": {
    "taskId": "&lt;taskId&gt;",
    "status": "completed",
    "videoId": "7401234567890123456",
    "title": "视频标题",
    "fileSize": 4194304,
    "cached": true,
    "downloadUrl": "${safeBaseUrl}/videos/7401234567890123456",
    "expiresAt": "2026-12-13T09:30:05.000Z"
  }
}`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#f5f4ef">
<title>抖音视频下载</title>
<style>${BASE_CSS}</style>
</head>
<body>
<main>
<header>
  <div class="brand">
    <span class="mark" aria-hidden="true">↓</span>
    <h1>抖音视频下载</h1>
  </div>
  ${logoutHtml}
</header>

<section class="card">
  <form id="download-form" action="/download" method="post">
    <label for="share">分享文案或视频链接</label>
    <p class="hint" id="hint">从抖音复制后直接粘贴，整段文案也可以。缓存命中时直接从 Cloudflare R2 极速下载。</p>
    <textarea id="share" name="text" aria-describedby="hint" placeholder="https://v.douyin.com/…" maxlength="6000" required spellcheck="false"></textarea>
    <div class="actions">
      <button type="submit" class="primary-submit">下载 MP4</button>
    </div>
  </form>
</section>

<section class="card" aria-labelledby="history-heading">
  <div class="section-head">
    <div>
      <h2 id="history-heading">下载记录</h2>
      <p class="sub">临时缓存默认保留 ${escapeHtml(String(options.cacheTtlHours))} 小时，过期自动清理；过期后点击下载将自动回源重抓。</p>
    </div>
    <button type="button" id="refresh-btn" class="btn-secondary">刷新</button>
  </div>
  <p id="history-status" class="empty">正在加载记录…</p>
  <ul id="history-list" class="list"></ul>
</section>

<section class="card tabbed-section" id="agent-card" aria-labelledby="agent-heading">
  <div class="section-head">
    <div>
      <h2 id="agent-heading">Agent 一键接入（MCP &amp; Skill）</h2>
      <p class="sub">一键复制发给任意 AI Agent（Claude Code / Cursor / Codex / Antigravity / Windsurf / Cline / OpenClaw 等），让它自动安装；装好后直接发抖音分享链接即可下载视频。</p>
    </div>
  </div>

  ${agentAuthWarnHtml}

  <div class="api-status-grid">
    <div class="stat-box">
      <p class="stat-label">Remote MCP（Streamable HTTP）</p>
      <p class="stat-val"><code>${safeMcpUrl}</code></p>
    </div>
    <div class="stat-box">
      <p class="stat-label">Agent Skill 文件</p>
      <p class="stat-val"><code>${safeSkillUrl}</code></p>
    </div>
  </div>

  ${agentTokenBarHtml}

  <div class="quick-copy-row">
    <button type="button" class="btn btn-small quick-copy-btn" data-copy-panel="universal">一键复制给所有 Agent（MCP + Skill）</button>
    <button type="button" class="btn-secondary btn-small quick-copy-btn" data-copy-panel="skill-prompt">复制 Skill 安装指令</button>
    <button type="button" class="btn-secondary btn-small quick-copy-btn" data-copy-panel="mcp-prompt">复制 MCP 安装指令</button>
    <button type="button" class="btn-secondary btn-small quick-copy-btn" data-copy-panel="mcp-json">复制 MCP JSON</button>
    <a class="btn btn-secondary btn-small" href="/skill.md?download=1">下载 SKILL.md</a>
  </div>

  <div class="code-tabs">
    <div class="tab-group" role="tablist" aria-label="Agent 接入配置预览">
      <button type="button" class="tab-btn active" role="tab" aria-selected="true" data-tab="universal">全能安装指令</button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="skill-prompt">Skill 指令</button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="skill-md">SKILL.md</button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="mcp-prompt">MCP 指令</button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="mcp-json">MCP JSON</button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="mcp-cli">CLI 命令</button>
    </div>
    <button type="button" class="btn-secondary btn-small section-copy-btn" data-idle-label="复制当前内容">复制当前内容</button>
  </div>
  <pre class="code-block code-block-scroll agent-panel" data-panel="universal"><code>${universalPrompt}</code></pre>
  <pre class="code-block code-block-scroll agent-panel" data-panel="skill-prompt" hidden><code>${skillInstallPrompt}</code></pre>
  <pre class="code-block code-block-scroll agent-panel" data-panel="skill-md" hidden><code>${skillMarkdown}</code></pre>
  <pre class="code-block code-block-scroll agent-panel" data-panel="mcp-prompt" hidden><code>${mcpInstallPrompt}</code></pre>
  <pre class="code-block code-block-scroll agent-panel" data-panel="mcp-json" hidden><code>${mcpConfigJson}</code></pre>
  <pre class="code-block code-block-scroll agent-panel" data-panel="mcp-cli" hidden><code>${mcpCliCommands}</code></pre>
</section>

<section class="card tabbed-section" aria-labelledby="api-heading">
  <div class="section-head">
    <div>
      <h2 id="api-heading">异步 API 接入</h2>
      <p class="sub">供其他服务异步调用：提交链接后立即返回 202 任务号，支持轮询与可选 Webhook 签名回调。</p>
    </div>
    <button type="button" id="copy-base-btn" class="btn-secondary" data-copy="${safeBaseUrl}">复制域名</button>
  </div>

  <div class="api-status-grid">
    <div class="stat-box">
      <p class="stat-label">API Base URL</p>
      <p class="stat-val"><code>${safeBaseUrl}</code></p>
    </div>
    <div class="stat-box">
      <p class="stat-label">接口鉴权</p>
      <p class="stat-val">${apiAuthBadge}<span>${options.apiTokenEnabled ? 'Bearer / X-API-Key' : '当前开放调用'}</span></p>
    </div>
    <div class="stat-box">
      <p class="stat-label">解析回源 &amp; 缓存</p>
      <p class="stat-val">${originBadge}<span>${escapeHtml(String(options.cacheTtlHours))}h · ≤${escapeHtml(String(options.maxCacheMb))}MB</span></p>
    </div>
  </div>

  <ul class="ep-list">
    <li class="ep-item">
      <span class="method method-post">POST</span>
      <code class="ep-path">/api/v1/tasks</code>
      <span class="ep-desc">创建异步任务（命中缓存秒回 200，否则返回 202；支持 <code>webhookUrl</code>、<code>webhookSecret</code>、<code>forceRefresh</code>）</span>
    </li>
    <li class="ep-item">
      <span class="method method-get">GET</span>
      <code class="ep-path">/api/v1/tasks/:taskId</code>
      <span class="ep-desc">查询任务状态（<code>pending</code> / <code>processing</code> / <code>completed</code> / <code>failed</code>）与 <code>downloadUrl</code></span>
    </li>
    <li class="ep-item">
      <span class="method method-get">GET</span>
      <code class="ep-path">/api/v1/tasks</code>
      <span class="ep-desc">分页列出近期任务（支持 <code>?status=&amp;limit=&amp;offset=</code>）</span>
    </li>
    <li class="ep-item">
      <span class="method method-get">GET</span>
      <code class="ep-path">/videos/:videoId</code>
      <span class="ep-desc">下载 MP4 文件（R2 缓存命中零出口流量，支持 HTTP <code>Range</code> 分片）</span>
    </li>
    <li class="ep-item">
      <span class="method method-post">POST</span>
      <code class="ep-path">/mcp</code>
      <span class="ep-desc">远程 MCP Server（Streamable HTTP JSON-RPC 2.0，提供 <code>download_douyin_video</code> 等工具）</span>
    </li>
    <li class="ep-item">
      <span class="method method-get">GET</span>
      <code class="ep-path">/skill.md</code>
      <span class="ep-desc">动态生成当前实例的 Agent <code>SKILL.md</code>（加 <code>?download=1</code> 直接下载）</span>
    </li>
    <li class="ep-item">
      <span class="method method-get">GET</span>
      <code class="ep-path">/healthz</code>
      <span class="ep-desc">健康检查（返回 <code>{"ok":true}</code>）</span>
    </li>
  </ul>

  <div class="code-tabs">
    <div class="tab-group" role="tablist" aria-label="API 调用示例">
      <button type="button" class="tab-btn active" role="tab" aria-selected="true" data-tab="create">创建任务</button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="poll">轮询与下载</button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="webhook">Webhook 回调</button>
    </div>
    <button type="button" id="copy-code-btn" class="btn-secondary btn-small section-copy-btn" data-idle-label="复制示例">复制示例</button>
  </div>
  <pre class="code-block" data-panel="create"><code>${createSnippet}</code></pre>
  <pre class="code-block" data-panel="poll" hidden><code>${pollSnippet}</code></pre>
  <pre class="code-block" data-panel="webhook" hidden><code>${webhookSnippet}</code></pre>
</section>
</main>

<script>
(() => {
  const listEl = document.getElementById('history-list');
  const statusEl = document.getElementById('history-status');
  const refreshBtn = document.getElementById('refresh-btn');
  const formEl = document.getElementById('download-form');

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '大小未知';
    const units = ['B', 'KB', 'MB', 'GB'];
    let size = bytes;
    let idx = 0;
    while (size >= 1024 && idx < units.length - 1) {
      size /= 1024;
      idx += 1;
    }
    return size.toFixed(idx === 0 ? 0 : 1) + ' ' + units[idx];
  }

  function formatTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('zh-CN', { hour12: false });
  }

  function formatRemaining(expiresAt) {
    const ms = Date.parse(expiresAt) - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return '即将过期';
    const mins = Math.ceil(ms / 60000);
    if (mins < 60) return '剩余 ' + mins + ' 分钟';
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins > 0 ? '剩余 ' + hours + ' 小时 ' + remMins + ' 分' : '剩余 ' + hours + ' 小时';
  }

  function renderItems(items) {
    listEl.textContent = '';
    if (!items || items.length === 0) {
      statusEl.textContent = '暂无下载记录。';
      statusEl.style.display = '';
      return;
    }
    statusEl.style.display = 'none';

    for (const item of items) {
      const li = document.createElement('li');
      li.className = 'item';

      const info = document.createElement('div');
      info.className = 'item-info';

      const title = document.createElement('p');
      title.className = 'item-title';
      title.textContent = item.title || ('视频 ' + item.videoId);
      info.appendChild(title);

      const meta = document.createElement('div');
      meta.className = 'item-meta';

      const badge = document.createElement('span');
      badge.className = item.cached ? 'badge badge-cached' : 'badge badge-expired';
      badge.textContent = item.cached
        ? '已缓存 · ' + formatRemaining(item.expiresAt)
        : '缓存已过期';
      meta.appendChild(badge);

      const details = document.createElement('span');
      const parts = [
        formatBytes(item.fileSize),
        '下载 ' + item.downloadCount + ' 次',
        formatTime(item.lastDownloadedAt),
      ].filter(Boolean);
      details.textContent = parts.join(' · ');
      meta.appendChild(details);

      info.appendChild(meta);
      li.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'item-actions';

      const dl = document.createElement('a');
      dl.className = 'btn btn-small';
      dl.href = item.downloadUrl;
      dl.textContent = item.cached ? '下载 MP4' : '重新拉取';
      dl.addEventListener('click', () => {
        setTimeout(loadHistory, 2000);
      });
      actions.appendChild(dl);

      if (item.cached) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'btn-secondary btn-small';
        clearBtn.textContent = '清缓存';
        clearBtn.addEventListener('click', async () => {
          clearBtn.disabled = true;
          await fetch('/api/cache/' + encodeURIComponent(item.videoId), { method: 'DELETE' });
          await loadHistory();
        });
        actions.appendChild(clearBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger btn-small';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        delBtn.disabled = true;
        await fetch('/api/history/' + encodeURIComponent(item.videoId), { method: 'DELETE' });
        await loadHistory();
      });
      actions.appendChild(delBtn);

      li.appendChild(actions);
      listEl.appendChild(li);
    }
  }

  async function loadHistory() {
    try {
      const resp = await fetch('/api/history', { headers: { Accept: 'application/json' } });
      if (resp.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      renderItems(data.items || []);
    } catch {
      statusEl.textContent = '加载下载记录失败，请点击刷新重试。';
      statusEl.style.display = '';
    }
  }

  refreshBtn.addEventListener('click', loadHistory);
  formEl.addEventListener('submit', () => {
    setTimeout(loadHistory, 3500);
    setTimeout(loadHistory, 8000);
  });

  const copyBaseBtn = document.getElementById('copy-base-btn');
  const tokenInput = document.getElementById('agent-token-input');
  const tokenToggleBtn = document.getElementById('agent-token-toggle');
  const tokenClearBtn = document.getElementById('agent-token-clear');
  const allCodeNodes = Array.from(document.querySelectorAll('.code-block > code'));

  for (const codeEl of allCodeNodes) {
    codeEl.dataset.rawTemplate = codeEl.textContent || '';
  }

  function applyLocalToken() {
    const rawToken = tokenInput ? tokenInput.value.trim() : '';
    const replacement = rawToken || '<API_TOKEN>';
    for (const codeEl of allCodeNodes) {
      const tpl = codeEl.dataset.rawTemplate || '';
      if (tpl.includes('<API_TOKEN>')) {
        codeEl.textContent = tpl.split('<API_TOKEN>').join(replacement);
      }
    }
  }

  if (tokenInput) {
    tokenInput.addEventListener('input', applyLocalToken);
  }
  if (tokenToggleBtn && tokenInput) {
    tokenToggleBtn.addEventListener('click', () => {
      const show = tokenInput.type === 'password';
      tokenInput.type = show ? 'text' : 'password';
      tokenToggleBtn.textContent = show ? '隐藏' : '显示';
    });
  }
  if (tokenClearBtn && tokenInput) {
    tokenClearBtn.addEventListener('click', () => {
      tokenInput.value = '';
      applyLocalToken();
    });
  }

  async function writeClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (!ok) {
      throw new Error('copy failed');
    }
  }

  async function copyText(text, btn, idleLabel) {
    const original = idleLabel || btn.dataset.idleLabel || btn.textContent || '复制';
    btn.dataset.idleLabel = original;
    try {
      await writeClipboard(text);
      btn.textContent = '已复制 ✓';
      setTimeout(() => { btn.textContent = original; }, 1600);
    } catch {
      btn.textContent = '复制失败';
      setTimeout(() => { btn.textContent = original; }, 1600);
    }
  }

  function activateTab(section, target) {
    const btns = Array.from(section.querySelectorAll('.tab-btn'));
    const panels = Array.from(section.querySelectorAll('.code-block'));
    for (const b of btns) {
      const active = b.getAttribute('data-tab') === target;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    for (const panel of panels) {
      panel.hidden = panel.getAttribute('data-panel') !== target;
    }
  }

  for (const section of Array.from(document.querySelectorAll('.tabbed-section'))) {
    const btns = Array.from(section.querySelectorAll('.tab-btn'));
    const panels = Array.from(section.querySelectorAll('.code-block'));
    const copyBtn = section.querySelector('.section-copy-btn');

    for (const btn of btns) {
      btn.addEventListener('click', () => {
        activateTab(section, btn.getAttribute('data-tab'));
      });
    }

    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        const activePanel = panels.find((p) => !p.hidden);
        if (activePanel) {
          copyText(activePanel.textContent || '', copyBtn, copyBtn.getAttribute('data-idle-label') || '复制');
        }
      });
    }
  }

  const agentCard = document.getElementById('agent-card');
  if (agentCard) {
    for (const quickBtn of Array.from(agentCard.querySelectorAll('.quick-copy-btn'))) {
      quickBtn.addEventListener('click', () => {
        const target = quickBtn.getAttribute('data-copy-panel');
        if (!target) return;
        activateTab(agentCard, target);
        const panel = agentCard.querySelector('.code-block[data-panel="' + target + '"]');
        if (panel) {
          copyText(panel.textContent || '', quickBtn);
        }
      });
    }
  }

  if (copyBaseBtn) {
    copyBaseBtn.addEventListener('click', () => {
      copyText(copyBaseBtn.getAttribute('data-copy') || window.location.origin, copyBaseBtn, '复制域名');
    });
  }

  loadHistory();
})();
</script>
</body>
</html>`;
}

export function renderLoginPage(options: { error?: string; next?: string } = {}): string {
  const errorHtml = options.error
    ? `<p class="error-banner" role="alert">${escapeHtml(options.error)}</p>`
    : '';
  const nextValue = escapeHtml(options.next || '/');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#f5f4ef">
<title>访问验证 - 抖音视频下载</title>
<style>${BASE_CSS}</style>
</head>
<body>
<main>
<header>
  <div class="brand">
    <span class="mark" aria-hidden="true">↓</span>
    <h1>抖音视频下载</h1>
  </div>
</header>
<section class="card">
  ${errorHtml}
  <form action="/login" method="post">
    <input type="hidden" name="next" value="${nextValue}">
    <label for="password">访问口令</label>
    <p class="hint">此站点已开启访问保护，请输入口令继续。</p>
    <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
    <div class="actions">
      <button type="submit" class="primary-submit">进入下载页</button>
    </div>
  </form>
</section>
</main>
</body>
</html>`;
}

export function renderErrorPage(message: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#f5f4ef">
<title>下载提示</title>
<style>${BASE_CSS}</style>
</head>
<body>
<main>
<section class="card">
  <h1>下载提示</h1>
  <p style="margin:14px 0 20px">${escapeHtml(message)}</p>
  <a class="btn" href="/">返回下载页</a>
</section>
</main>
</body>
</html>`;
}
