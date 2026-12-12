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
textarea, input[type="password"] { display: block; width: 100%; padding: 13px 15px; border: 1px solid #aebcb0; border-radius: 10px; background: #fafbf8; font: inherit; color: inherit }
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
@media(max-width: 540px) {
  .primary-submit { width: 100% }
  .item-actions { width: 100% }
  .item-actions > * { flex: 1 1 auto }
}
`;

export function renderHomePage(options: {
  authEnabled: boolean;
  cacheTtlHours: number;
}): string {
  const logoutHtml = options.authEnabled
    ? `<form action="/logout" method="post" style="margin:0"><button type="submit" class="btn-secondary">退出登录</button></form>`
    : '';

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
