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


@app.get('/')
def home():
    return send_file(INDEX)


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
    origin = request.headers.get('Origin')
    if origin and urlsplit(origin).netloc != request.host:
        raise DownloadError('请在下载页面内提交链接。', 403)
    try:
        item_id = video_id(request.form.get('text', ''))
        return video_response(player_detail(item_id), item_id)
    except (BrowserError, requests.RequestException, ValueError) as exc:
        app.logger.warning('Playback resolution failed (%s)', type(exc).__name__)
        raise DownloadError('暂时无法从抖音官方播放器获取视频，请稍后再试。', 502) from None
