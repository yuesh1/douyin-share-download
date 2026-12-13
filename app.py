import hmac
import os
import re
from itertools import islice
from pathlib import Path
from urllib.parse import quote, urljoin, urlsplit

import requests
from flask import Flask, Response, jsonify, render_template_string, request, send_file
from playwright.sync_api import Error as BrowserError, sync_playwright

app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 32 * 1024
INDEX = Path(__file__).with_name('index.html')
PLAYER = 'https://open.douyin.com/player/video'
VIDEO_PATH = re.compile(r'/(?:share/)?video/([0-9]{10,22})/?')
URL = re.compile(r'https?://[^\s<>"\u3000-\u303f\uff00-\uffef\u3400-\u9fff]+', re.I)
SHORT = re.compile(r'/[A-Za-z0-9_-]{3,80}/?')
PAGE_HOSTS = {'www.douyin.com', 'douyin.com', 'www.iesdouyin.com'}
ERROR_PAGE = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>下载提示</title><main style="max-width:32rem;margin:14vh auto;padding:1.5rem;font:1.1rem/1.7 system-ui"><h1>下载提示</h1><p>{{ message }}</p><a href="./">返回下载页</a></main></html>'''


class DownloadError(Exception):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


@app.errorhandler(DownloadError)
def report_error(error):
    if request.accept_mimetypes.best == 'application/json':
        return jsonify(error=str(error)), error.status
    return render_template_string(ERROR_PAGE, message=str(error)), error.status


@app.after_request
def add_security_headers(response):
    response.headers.setdefault('X-Content-Type-Options', 'nosniff')
    response.headers.setdefault('X-Frame-Options', 'DENY')
    response.headers.setdefault('Referrer-Policy', 'same-origin')
    response.headers.setdefault('X-Robots-Tag', 'noindex, nofollow')
    return response


@app.get('/healthz')
def healthz():
    return jsonify(ok=True)


@app.get('/robots.txt')
def robots_txt():
    return Response('User-agent: *\nDisallow: /\n', mimetype='text/plain; charset=utf-8')


@app.get('/')
def home():
    require_origin_token()
    return send_file(INDEX)


@app.get('/skill.md')
@app.get('/SKILL.md')
def skill_md():
    require_origin_token()
    base_url = request.url_root.rstrip('/')
    token_enabled = bool(os.environ.get('ORIGIN_TOKEN', ''))
    auth_note = (
        'This origin requires `X-Origin-Token: <ORIGIN_TOKEN>` (read from `$DOUYIN_ORIGIN_TOKEN` if set).'
        if token_enabled
        else 'This origin does not require an authentication header.'
    )
    auth_block = (
        'AUTH_TOKEN="${DOUYIN_ORIGIN_TOKEN:-<ORIGIN_TOKEN>}"\nAUTH_ARGS=(-H "X-Origin-Token: ${AUTH_TOKEN}")'
        if token_enabled
        else 'AUTH_ARGS=()'
    )
    content = f"""---
name: douyin-share-download
description: Download Douyin (抖音) videos as MP4 files whenever the user sends a Douyin share text, v.douyin.com short link, or douyin.com/video URL.
---

# Douyin Video Downloader Skill (Standalone Origin)

Use this skill whenever the user sends a Douyin share message, short link (`https://v.douyin.com/...`), or video URL (`https://www.douyin.com/video/...`) and wants to download the MP4 video.

## Service Configuration

- **Origin URL**: `{base_url}`
- **Download Endpoint**: `POST {base_url}/download`
- **Authentication**: {auth_note}

## Download Command

```bash
set -euo pipefail

BASE_URL="{base_url}"
DOUYIN_TEXT='<paste user share text or link here>'
OUT_DIR="${{OUT_DIR:-.}}"
{auth_block}

mkdir -p "$OUT_DIR"
HEADERS_FILE=$(mktemp)
TMP_MP4=$(mktemp "${{OUT_DIR%/}}/.douyin-XXXXXX.mp4")
trap 'rm -f "$HEADERS_FILE" "$TMP_MP4"' EXIT

curl -fsSL -X POST "${{BASE_URL}}/download" \\
  ${{AUTH_ARGS[@]+"${{AUTH_ARGS[@]}}"}} \\
  --data-urlencode "text=${{DOUYIN_TEXT}}" \\
  -D "$HEADERS_FILE" \\
  -o "$TMP_MP4"

FILENAME=$(python3 -c '
import re, sys
from urllib.parse import unquote
headers = {{}}
with open(sys.argv[1], "r", encoding="utf-8", errors="ignore") as f:
    for line in f:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()
vid = headers.get("x-video-id", "video")
title = unquote(headers.get("x-video-title", "douyin"))
title = re.sub(r"[\\x00-\\x1f\\x7f/\\\\:*?\\"<>|]", "", title).strip()[:60] or "douyin"
print(f"{{title}}-{{vid}}.mp4")
' "$HEADERS_FILE")

OUT_PATH="${{OUT_DIR%/}}/${{FILENAME}}"
mv "$TMP_MP4" "$OUT_PATH"
echo "Saved: $OUT_PATH"
```
"""
    headers = {'Cache-Control': 'private, no-store'}
    if request.args.get('download') == '1':
        headers['Content-Disposition'] = 'attachment; filename="SKILL.md"'
    return Response(content, mimetype='text/markdown; charset=utf-8', headers=headers)


def video_id(text):
    for candidate in URL.findall(text):
        try:
            link = urlsplit(candidate.rstrip('.,;:!?)\'】》'))
        except ValueError:
            continue
        host = link.netloc.lower()
        if host == 'v.douyin.com' and SHORT.fullmatch(link.path):
            short = 'https://v.douyin.com' + link.path
            with requests.get(short, allow_redirects=False, stream=True, timeout=10) as response:
                destination = response.headers.get('Location', '')
                if not response.is_redirect or not destination:
                    raise DownloadError('这条抖音短链没有跳转到作品，请重新复制分享链接。')
                link = urlsplit(urljoin(short, destination))
                host = link.netloc.lower()
        if host in PAGE_HOSTS:
            match = VIDEO_PATH.fullmatch(link.path)
            if match:
                return match[1]
    raise DownloadError('请粘贴抖音视频分享文案、短链接或视频页面地址。', 400)


def player_detail(item_id):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            channel=os.environ.get('BROWSER_CHANNEL', 'chrome'), chromium_sandbox=True
        )
        try:
            page = browser.new_page(locale='zh-CN')
            def is_detail(response):
                url = urlsplit(response.url)
                return url.hostname == 'www.douyin.com' and url.path.rstrip('/') == '/aweme/v1/web/aweme/detail'

            with page.expect_response(is_detail, timeout=25000) as event:
                page.goto(f'{PLAYER}?vid={item_id}', wait_until='commit', timeout=20000)
            response = event.value
            detail = response.json().get('aweme_detail') if response.ok else None
        finally:
            browser.close()
    if not detail or str(detail.get('aweme_id')) != item_id:
        raise DownloadError('抖音播放器未提供这条作品，请确认视频仍然公开可播放。')
    return detail


def media_urls(video):
    addresses = [video.get('play_addr'), video.get('play_addr_h264'), video.get('play_addr_265')]
    addresses.extend(rate.get('play_addr') for rate in video.get('bit_rate') or [])
    addresses = [addr for addr in addresses if addr and addr.get('url_list')]
    addresses.sort(key=lambda addr: ((addr.get('width') or 0) * (addr.get('height') or 0), addr.get('data_size') or 0), reverse=True)
    seen = set()
    for addr in addresses:
        for url in addr['url_list']:
            parts = urlsplit(url)
            if parts.scheme == 'https' and parts.netloc.endswith('.douyinvod.com') and url not in seen:
                seen.add(url)
                yield url


def video_response(detail, item_id):
    video = detail.get('video') or {}
    if detail.get('images') or not video.get('play_addr'):
        raise DownloadError('这条作品没有可下载的单视频。')
    # Try alternate CDN addresses if the preferred MP4 is unavailable.
    for url in islice(media_urls(video), 4):
        upstream = None
        try:
            upstream = requests.get(url, headers={'Referer': PLAYER, 'Accept-Encoding': 'identity'},
                                    stream=True, timeout=(5, 20), allow_redirects=False)
            chunks = upstream.iter_content(64 * 1024)
            first = next(chunks, b'') if upstream.status_code == 200 else b''
            if first[4:8] == b'ftyp':
                break
        except requests.RequestException:
            pass
        if upstream is not None:
            upstream.close()
    else:
        raise DownloadError('抖音暂时没有返回可下载的 MP4，请稍后重试。', 502)

    def stream():
        try:
            yield first
            yield from chunks
        finally:
            upstream.close()

    title = re.sub(r'[\x00-\x1f\x7f/\\:*?"<>|]', '', detail.get('desc') or '').strip()[:60]
    filename = f'{title or "抖音视频"}-{item_id}.mp4'
    result = Response(stream(), mimetype='video/mp4')
    result.call_on_close(upstream.close)
    result.headers['Content-Disposition'] = f"attachment; filename=\"douyin-{item_id}.mp4\"; filename*=UTF-8''{quote(filename, safe='')}"
    result.headers['X-Video-Id'] = item_id
    result.headers['X-Video-Title'] = quote(title or '抖音视频', safe='')
    size = upstream.headers.get('Content-Length')
    if size and size.isdecimal():
        result.content_length = int(size)
    result.headers['Cache-Control'] = 'private, no-store'
    return result


def require_origin_token():
    expected = os.environ.get('ORIGIN_TOKEN', '')
    if not expected:
        return
    provided = request.headers.get('X-Origin-Token', '')
    if not hmac.compare_digest(provided, expected):
        raise DownloadError('回源鉴权失败。', 401)


@app.post('/api/resolve')
def resolve():
    require_origin_token()
    payload = request.get_json(silent=True) if request.is_json else None
    text = payload.get('text', '') if isinstance(payload, dict) else request.form.get('text', '')
    if not isinstance(text, str):
        raise DownloadError('请粘贴抖音视频分享文案、短链接或视频页面地址。', 400)
    try:
        return jsonify(video_id=video_id(text))
    except requests.RequestException:
        raise DownloadError('暂时无法解析这条抖音短链，请稍后再试。', 502) from None


@app.post('/download')
def download():
    require_origin_token()
    fetch_site = (request.headers.get('Sec-Fetch-Site') or '').strip().lower()
    if fetch_site == 'cross-site':
        raise DownloadError('请在下载页面内提交链接。', 403)
    origin = (request.headers.get('Origin') or '').strip()
    if origin and origin.lower() != 'null' and urlsplit(origin).netloc != request.host:
        raise DownloadError('请在下载页面内提交链接。', 403)
    try:
        item_id = video_id(request.form.get('text', ''))
        return video_response(player_detail(item_id), item_id)
    except (BrowserError, requests.RequestException, ValueError) as exc:
        app.logger.warning('Playback resolution failed (%s)', type(exc).__name__)
        raise DownloadError('暂时无法从抖音官方播放器获取视频，请稍后再试。', 502) from None
