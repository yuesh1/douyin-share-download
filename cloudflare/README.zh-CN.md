# Cloudflare 混合部署（Worker + D1 + R2）

[English](README.md) | 简体中文

将下载页面、下载记录和临时视频缓存部署到 Cloudflare（免费额度即可运行），仅在缓存未命中时通过 Cloudflare Tunnel 回源到你自托管的 Docker 或 Linux 节点执行浏览器解析。

## 架构说明

- **Cloudflare Worker（`src/`）**：托管网页、可选访问口令登录（`APP_PASSWORD`）、下载记录接口与 MP4 流式分发。
- **Cloudflare D1（`DB`）**：存储下载记录（`video_id`、标题、文件大小、下载次数、时间与缓存状态）。
- **Cloudflare R2（`VIDEO_CACHE`）**：临时缓存 MP4 文件（默认保留 **24 小时**，可通过 `CACHE_TTL_HOURS` 调整），零出口流量费，支持 HTTP `Range` 分片下载。
- **自托管解析节点（`../app.py`）**：仅在 R2 缓存未命中（或短链需要回源 `/api/resolve`）时被调用，支持 `ORIGIN_TOKEN` 共享密钥和可选的 Cloudflare Access Service Token 鉴权。
- **自动过期清理**：每小时运行一次 Cron Trigger（`0 * * * *`），自动删除 R2 中已过期的视频文件并保留 D1 中的历史记录；缓存过期后在历史列表点击「重新拉取」会自动回源重新缓存。也可在 Cloudflare 控制台为 `videos/` 前缀配置 R2 Object Lifecycle 规则（1 天自动过期）作为双保险。

## 1. 准备自托管解析节点

在自托管 Docker 或 systemd 实例上配置共享密钥 `ORIGIN_TOKEN`，防止隧道地址被第三方直接调用：

- **Docker Compose**：在仓库根目录 `.env` 中加入 `ORIGIN_TOKEN=<随机密钥>`，再运行 `docker compose up -d --build`。
- **systemd**：在 `douyin-share-download.service` 的 `[Service]` 下添加 `Environment=ORIGIN_TOKEN=<随机密钥>`，然后重载并重启服务。

通过 [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) 将本机 `http://127.0.0.1:3876` 映射到私有或专用域名（如 `https://origin-douyin.example.com`）。如需更强防护，还可为该回源域名配置 Cloudflare Access Service Token。

## 2. 创建 D1 数据库与 R2 存储桶

进入 `cloudflare/` 目录执行：

```sh
npm install
npx wrangler login

# 创建 D1 数据库，并将输出的 database_id 填入 wrangler.toml
npx wrangler d1 create douyin-share-download

# 创建 R2 存储桶（可选：在控制台为前缀 videos/ 添加 1 天生命周期规则）
npx wrangler r2 bucket create douyin-share-download-cache
```

将 `database_id` 填回 [`wrangler.toml`](wrangler.toml) 后，执行建表迁移：

```sh
npm run db:migrate:remote
```

## 3. 配置密钥并部署

```sh
# 必填：自托管解析节点地址（Cloudflare Tunnel 域名）
npx wrangler secret put ORIGIN_URL

# 推荐：与自托管节点的 ORIGIN_TOKEN 保持一致
npx wrangler secret put ORIGIN_TOKEN

# 推荐：保护 /api/v1/* 异步任务 API 的访问令牌（支持 Authorization: Bearer 或 X-API-Key）
npx wrangler secret put API_TOKEN

# 推荐：开启内置访问口令登录页。注意：若配置了 API_TOKEN 但未配置 APP_PASSWORD，网页默认拒绝匿名访问（Fail-Closed），除非显式设置环境变量 ALLOW_PUBLIC_WEB=true
npx wrangler secret put APP_PASSWORD

# 可选：仅当回源 Tunnel 额外启用了 Cloudflare Access Service Token 时配置
npx wrangler secret put CF_ACCESS_CLIENT_ID
npx wrangler secret put CF_ACCESS_CLIENT_SECRET
```

部署 Worker：

```sh
npm run deploy
```

## 可调环境变量（`wrangler.toml`）

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `CACHE_TTL_HOURS` | `24` | R2 临时缓存保留时长（小时），到期后由 Cron 自动清理 |
| `MAX_CACHE_MB` | `100` | 允许写入 R2 的单个 MP4 最大体积（MiB），超出则直接流式透传（`X-Cache: BYPASS`） |

## 本地联调与测试

```sh
cp .dev.vars.example .dev.vars
# 先在本地启动 Python 服务（http://127.0.0.1:3876）
npm run db:migrate:local
npm run dev
```

运行类型检查与单元测试：

```sh
npm run typecheck
npm test
```
