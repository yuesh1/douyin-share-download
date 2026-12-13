# 抖音视频下载

[English](README.md) | 简体中文

一个可自托管的抖音视频下载页。在手机或电脑上粘贴整段分享文案或视频链接，点击「下载 MP4」即可保存文件。

服务通过公开分享短链取得作品 ID，再用临时 Chrome 会话打开抖音官方嵌入播放器。按播放器提供的分辨率和文件大小选择播放版本，从抖音 CDN 流式返回，不转码，不在服务器保留视频。作品须能在嵌入播放器中公开播放。图集、直播和需要登录的作品不在此应用支持范围内。

## Docker 一键部署

准备好 Docker 和 Compose 插件后运行：

```sh
git clone https://github.com/yuesh1/douyin-share-download.git && cd douyin-share-download && docker compose up -d --build
```

打开 <http://127.0.0.1:3876>。浏览器和 Python 环境都在镜像内。首次构建会下载 [Microsoft 的 Playwright 基础镜像](https://playwright.dev/python/docs/docker) 和 [PyPI](https://pypi.org/) 上的依赖。

若端口已占用，可在仓库目录运行 `PORT=3877 docker compose up -d --build`，然后访问 `http://127.0.0.1:3877`。要让手机访问，在已登录 Tailscale 的宿主机上运行 `tailscale serve --bg --https=10443 http://127.0.0.1:3876`，使用自定义端口时同步替换 `3876`。手机连上同一 tailnet 后打开命令输出的 HTTPS 地址。

更新用 `git pull --ff-only && docker compose up -d --build`，停用用 `docker compose down`。自定义端口也可以写入仓库目录的 `.env`，例如 `PORT=3877`，后续更新会沿用它。

## Linux 原生部署（systemd）

在 Linux 主机上安装 Google Chrome、Python 3.12 和 uv。要让自己的 Tailscale 设备访问下载页，先将主机接入同一 tailnet。以下命令使用 systemd 用户服务的默认安装目录：

```sh
mkdir -p ~/dev/personal/projects
cd ~/dev/personal/projects
git clone https://github.com/yuesh1/douyin-share-download.git
cd douyin-share-download
uv sync --locked
systemctl --user enable --now "$PWD/douyin-share-download.service"
tailscale serve --bg --https=10443 http://127.0.0.1:3876
```

在已连接同一 tailnet 的设备上打开 `tailscale serve` 输出的 HTTPS 地址。本机也可通过 `http://127.0.0.1:3876` 访问。

若安装在其他目录，请先调整服务文件中的 `WorkingDirectory` 和 `ExecStart`。如需在退出登录后继续运行或开机自动启动，可运行 `loginctl enable-linger "$USER"`。更新后用 `systemctl --user restart douyin-share-download` 重启。日志可通过 `journalctl --user -u douyin-share-download` 查看。

停用本应用：

```sh
tailscale serve --https=10443 off
systemctl --user disable --now douyin-share-download
```

## Cloudflare 混合部署（下载记录与临时缓存）

如需在 Cloudflare 上托管前端、保存下载记录（D1）、缓存临时 MP4（R2，默认 24 小时自动清理）并支持可选访问口令，同时继续通过自托管节点（配合 Cloudflare Tunnel）执行浏览器解析，请参阅 [cloudflare/README.zh-CN.md](cloudflare/README.zh-CN.md)。

如需配置 GitHub Actions 自动发布流水线（通过 Self-Hosted Runner 自动更新 Ubuntu Docker Compose 节点，并自动执行 Cloudflare Worker 与 D1 迁移部署），请参阅 [docs/CICD.zh-CN.md](docs/CICD.zh-CN.md)。

如需供其他后端服务异步调用（`POST /api/v1/tasks`、轮询查询、可选 Webhook 回调与 Bearer/API-Key 鉴权），或通过 **Remote MCP（`POST /mcp`）** / **Agent Skill（`GET /skill.md`、[`skills/douyin-share-download/SKILL.md`](skills/douyin-share-download/SKILL.md)）** 一键复制接入任意 AI Agent，请参阅 [docs/API.zh-CN.md](docs/API.zh-CN.md)。

## 第三方服务与开源致谢

用户无需提供抖音账号、登录 Cookie 或 API Key。整段分享文案提交到自托管实例，服务端从中提取短链或作品 ID。下表列出下载流程的主要外部服务。

| 服务 | 用途 | 主要发送的数据 |
| --- | --- | --- |
| 抖音短链 `v.douyin.com` | 将分享短链解析为作品地址（仅短链输入时访问） | 短链路径、服务器出口 IP 和常规请求头 |
| 抖音[官方嵌入播放器](https://open.douyin.com/player/video)与 `www.douyin.com` | 在临时 Chrome 会话中取得作品和播放信息 | 作品 ID、服务器出口 IP、浏览器信息与语言，以及该会话中播放器自行设置的 Cookie 和发出的请求 |
| 抖音 CDN `*.douyinvod.com` | 获取 MP4 | 播放器给出的媒体地址（含其参数）、播放器页面 Referer、服务器出口 IP 和常规请求头 |
| [Tailscale](https://tailscale.com/)（可选） | 让自己的设备访问下载页 | 账号、设备和网络连接元数据 |

使用 Tailscale 需要 Tailscale 账号；只在本机访问时不需要。启用其 HTTPS 证书后，设备名和 tailnet 域名会出现在公开的[证书透明度日志](https://tailscale.com/kb/1153/enabling-https)中。

感谢以下开源运行依赖：

- [Flask](https://github.com/pallets/flask)（BSD-3-Clause）
- [Gunicorn](https://github.com/benoitc/gunicorn)（MIT）
- [Playwright for Python](https://github.com/microsoft/playwright-python)（Apache-2.0）
- [Requests](https://github.com/psf/requests)（Apache-2.0）

Docker 版使用 Playwright 镜像内的 Chromium，原生部署默认使用 Google Chrome。容器的浏览器沙箱配置取自 [Playwright 官方 seccomp 配置](https://github.com/microsoft/playwright/blob/v1.65.2/utils/docker/seccomp_profile.json)，随仓库提供[许可证](licenses/playwright-LICENSE)。

选型时还评估过 [douyinVd](https://github.com/pwh-pwh/douyinVd) 和 [parse-video](https://github.com/wujunwei928/parse-video)（均为 MIT）。本应用最终采用官方嵌入播放器，没有依赖或调用这两个项目。

## 许可证

本项目代码采用 [MIT License](LICENSE) 开源。仓库中的 [`seccomp_profile.json`](seccomp_profile.json) 来自 Playwright，沿用其 [Apache-2.0 许可证](licenses/playwright-LICENSE)与[声明](licenses/playwright-NOTICE)。
