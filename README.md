# Douyin Video Downloader

English | [简体中文](README.zh-CN.md)

A self-hosted web page for downloading Douyin videos. Paste a full share message or video link on your phone or computer and click **"下载 MP4"** (Download MP4) to save the file.

The service extracts the video ID from a public share link and opens Douyin's official embed player in a temporary Chrome session. It selects the best playback stream by resolution and file size reported by the player, then streams the MP4 directly from Douyin's CDN without transcoding or storing videos on the server. Videos must be publicly playable in the embed player; image posts, livestreams, and login-gated videos are not supported.

## One-Command Docker Deployment

With Docker and the Compose plugin ready, run:

```sh
git clone https://github.com/yuesh1/douyin-share-download.git && cd douyin-share-download && docker compose up -d --build
```

Open <http://127.0.0.1:3876>. Both the browser and Python environment are bundled inside the image. The first build downloads [Microsoft's Playwright base image](https://playwright.dev/python/docs/docker) and Python dependencies from [PyPI](https://pypi.org/).

If port `3876` is already in use, run `PORT=3877 docker compose up -d --build` in the repository directory and visit `http://127.0.0.1:3877`. To access the page from your phone, run `tailscale serve --bg --https=10443 http://127.0.0.1:3876` on a host signed in to Tailscale (replacing `3876` if using a custom port), then open the HTTPS URL printed by the command on a phone connected to the same tailnet.

To update, run `git pull --ff-only && docker compose up -d --build`. To stop the service, run `docker compose down`. You can also write a custom port to `.env` in the repository directory (for example, `PORT=3877`) so future updates keep using it.

## Native Linux Deployment (systemd)

Install Google Chrome, Python 3.12, and `uv` on your Linux host. To access the page from your other Tailscale devices, join the host to your tailnet first. The commands below use the default directory configured in the systemd user service:

```sh
mkdir -p ~/dev/personal/projects
cd ~/dev/personal/projects
git clone https://github.com/yuesh1/douyin-share-download.git
cd douyin-share-download
uv sync --locked
systemctl --user enable --now "$PWD/douyin-share-download.service"
tailscale serve --bg --https=10443 http://127.0.0.1:3876
```

Open the HTTPS URL printed by `tailscale serve` on any device connected to the same tailnet. You can also access it locally at `http://127.0.0.1:3876`.

If you install the repository in a different directory, update `WorkingDirectory` and `ExecStart` in `douyin-share-download.service` first. To keep the service running after logout or start it automatically at boot, run `loginctl enable-linger "$USER"`. After updating, restart with `systemctl --user restart douyin-share-download`. Logs can be viewed with `journalctl --user -u douyin-share-download`.

To disable the app:

```sh
tailscale serve --https=10443 off
systemctl --user disable --now douyin-share-download
```

## Cloudflare Hybrid Deployment (Download History & Temporary Cache)

If you want download history (Cloudflare D1), temporary MP4 caching with 24-hour auto-expiration (Cloudflare R2 + hourly Cron cleanup), and optional passcode login while keeping browser resolution on your self-hosted instance via Cloudflare Tunnel, see [cloudflare/README.md](cloudflare/README.md).

For automated GitHub Actions CI/CD (auto-deploying both your Ubuntu Docker Compose origin via Self-Hosted Runner and Cloudflare Worker + D1 migrations), see [docs/CICD.md](docs/CICD.md).

For server-to-server asynchronous API integration (`POST /api/v1/tasks`, polling, optional webhooks, and Bearer/API-Key auth) as well as **Remote MCP (`POST /mcp`)** and **Agent Skill (`GET /skill.md`, [`skills/douyin-share-download/SKILL.md`](skills/douyin-share-download/SKILL.md))** one-click setup for AI Agents, see [docs/API.md](docs/API.md).

## Third-Party Services & Open-Source Credits

Users do not need to provide a Douyin account, login cookie, or API key. The full share text is submitted to your self-hosted instance, which extracts the short link or video ID on the server. The table below lists the main external services contacted during download.

| Service | Purpose | Primary Data Sent |
| --- | --- | --- |
| Douyin short links `v.douyin.com` | Resolves share short links to video URLs (contacted only for short-link inputs) | Short-link path, server egress IP, and standard HTTP headers |
| Douyin [official embed player](https://open.douyin.com/player/video) & `www.douyin.com` | Fetches video and playback metadata in a temporary Chrome session | Video ID, server egress IP, browser info and locale, plus cookies and requests made by the player within that session |
| Douyin CDN `*.douyinvod.com` | Downloads the MP4 | Media URL returned by the player (including its parameters), player page Referer, server egress IP, and standard HTTP headers |
| [Tailscale](https://tailscale.com/) (optional) | Exposes the download page privately to your own devices | Account, device, and network connection metadata |

Using Tailscale requires a Tailscale account and is not needed for local-only access. Enabling Tailscale HTTPS certificates records your device name and tailnet domain in public [Certificate Transparency logs](https://tailscale.com/kb/1153/enabling-https).

Thanks to the following open-source runtime dependencies:

- [Flask](https://github.com/pallets/flask) (BSD-3-Clause)
- [Gunicorn](https://github.com/benoitc/gunicorn) (MIT)
- [Playwright for Python](https://github.com/microsoft/playwright-python) (Apache-2.0)
- [Requests](https://github.com/psf/requests) (Apache-2.0)

The Docker image uses Chromium from the Playwright base image, while native deployment defaults to Google Chrome. The container's browser sandbox profile is taken from [Playwright's official seccomp profile](https://github.com/microsoft/playwright/blob/v1.65.2/utils/docker/seccomp_profile.json), with its [license](licenses/playwright-LICENSE) included in this repository.

During design evaluation, [douyinVd](https://github.com/pwh-pwh/douyinVd) and [parse-video](https://github.com/wujunwei928/parse-video) (both MIT) were also reviewed. This application ultimately uses the official embed player and does not depend on or call either project.

## License

This project is licensed under the [MIT License](LICENSE). [`seccomp_profile.json`](seccomp_profile.json) is from Playwright and remains under its [Apache-2.0 license](licenses/playwright-LICENSE) and [notice](licenses/playwright-NOTICE).
