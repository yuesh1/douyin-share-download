# 自动发布流水线（CI/CD）配置指南

[English](CICD.md) | 简体中文

仓库内置三条 GitHub Actions 流水线，实现合并到 `main` 后自动测试并发布：

- **[CI](../.github/workflows/ci.yml)**：在每次 PR 和 `main` 提交时自动运行 Python 单元测试、Gunicorn 配置检查，以及 Cloudflare Worker 的类型检查、单元测试与 `wrangler --dry-run` 打包检查。
- **[Deploy Ubuntu Origin](../.github/workflows/deploy-origin.yml)**：先在 GitHub 托管环境跑完单元测试，再通过 **GitHub Self-Hosted Runner** 在你的 Ubuntu 服务器上执行 [`scripts/deploy-origin.sh`](../scripts/deploy-origin.sh)，自动拉取最新代码、执行 `docker compose up -d --build` 并做本地健康检查（无需暴露公网 SSH 端口，也不用把 SSH 私钥存到 GitHub）。
- **[Deploy Cloudflare Worker](../.github/workflows/deploy-cloudflare.yml)**：运行测试、自动执行 D1 建表/迁移、部署 Cloudflare Worker，并在配置 `CLOUDFLARE_WORKER_URL` 后自动请求 `/healthz` 验活。

> **公开仓库安全设计**：自动部署通过仓库变量 `ENABLE_ORIGIN_DEPLOY=true` 和 `ENABLE_CLOUDFLARE_DEPLOY=true` 开关控制，且 Self-Hosted Runner **绝不会**在 `pull_request` 事件上触发，仅响应已合并的 `main` 提交或你手动点击 `Run workflow`。

## 一、配置 Ubuntu 自动发布（Self-Hosted Runner + Docker Compose）

在已安装 Docker Compose 的 Ubuntu 服务器上执行一次：

1. **确认运行 Runner 的用户可以直接执行 `docker compose`（免 `sudo`）**：
   ```sh
   sudo usermod -aG docker "$USER"
   # 重新登录 SSH（或重启）使 docker 用户组生效
   ```
2. **确认仓库目录中的 `.env` 已配置 `ORIGIN_TOKEN`**（默认目录为 `$HOME/douyin-share-download`；如果放在其他路径，请在第 4 步设置 `ORIGIN_DEPLOY_DIR`）：
   ```sh
   cd ~/douyin-share-download
   cat <<'EOF' >> .env
   ORIGIN_TOKEN=请替换成一段随机长密钥
   EOF
   ```
   并确保 Cloudflare Tunnel 已把回源域名（如 `https://origin-douyin.你的域名`）转发到 `http://127.0.0.1:3876`（或你自定义的 `PORT`）。
3. **在 Ubuntu 上安装 GitHub Self-Hosted Runner 并设为开机自启**：
   - 打开 GitHub 仓库页面 -> **Settings -> Actions -> Runners -> New self-hosted runner -> Linux**。
   - 按页面提示下载解压，执行 `./config.sh` 时务必加上 **`douyin-origin`** 标签：
     ```sh
     ./config.sh --url https://github.com/yuesh1/douyin-share-download --token <页面提供的TOKEN> --labels douyin-origin
     sudo ./svc.sh install
     sudo ./svc.sh start
     ```
4. **在 GitHub 仓库开启 Ubuntu 自动部署变量**（**Settings -> Secrets and variables -> Actions -> Variables**，或用 `gh`）：
   ```sh
   gh variable set ENABLE_ORIGIN_DEPLOY --body "true"
   # 可选：如果你的 Ubuntu 仓库不在 $HOME/douyin-share-download，请设置实际路径
   gh variable set ORIGIN_DEPLOY_DIR --body "/你的实际路径/douyin-share-download"
   ```

## 二、配置 Cloudflare 自动发布（Worker + D1 + R2）

1. **一次性创建 D1 数据库与 R2 存储桶**（在任意机器的 `cloudflare/` 目录执行）：
   ```sh
   cd cloudflare
   npm install
   npx wrangler login
   npx wrangler d1 create douyin-share-download
   npx wrangler r2 bucket create douyin-share-download-cache
   ```
   记下命令输出的 `database_id`（UUID）。
2. **一次性配置 Worker 运行时密钥**：
   ```sh
   npx wrangler secret put ORIGIN_URL
   npx wrangler secret put ORIGIN_TOKEN
   # 可选：开启内置访问口令登录页
   npx wrangler secret put APP_PASSWORD
   # 可选：如果回源 Tunnel 额外开启了 Cloudflare Access Service Token
   # npx wrangler secret put CF_ACCESS_CLIENT_ID
   # npx wrangler secret put CF_ACCESS_CLIENT_SECRET
   ```
3. **创建 Cloudflare API Token**（Cloudflare 控制台 -> **My Profile -> API Tokens -> Create Token**），勾选最小权限：
   - `Account` -> `Workers Scripts` -> `Edit`
   - `Account` -> `D1` -> `Edit`
   - `Account` -> `Workers R2 Storage` -> `Edit`
4. **在 GitHub 仓库配置 Secrets 与 Variables**（**Settings -> Secrets and variables -> Actions**）：

   | 类型 | 名称 | 是否必填 | 说明 |
   | --- | --- | --- | --- |
   | Secret | `CLOUDFLARE_API_TOKEN` | 必填 | 上一步创建的 Cloudflare API Token |
   | Secret | `CLOUDFLARE_ACCOUNT_ID` | 必填 | 你的 Cloudflare Account ID |
   | Variable | `CLOUDFLARE_D1_DATABASE_ID` | 必填 | D1 的 `database_id`（部署时动态注入，无需提交到公开仓库的 `wrangler.toml`） |
   | Variable | `ENABLE_CLOUDFLARE_DEPLOY` | 必填 | 设为 `true` 开启 `main` 分支自动部署 |
   | Variable | `CLOUDFLARE_CUSTOM_DOMAIN` | 可选 | Worker 自定义域名（如 `douyin.你的域名`），部署时自动注入 `custom_domain = true` 路由（需为 API Token 附加对应 Zone 的 `Workers Routes: Edit`、`DNS: Edit`、`Zone: Read`） |
   | Variable | `CLOUDFLARE_WORKER_URL` | 可选 | 部署后的访问地址（如 `https://douyin.你的域名`），用于自动校验 `/healthz`（若已配置 `CLOUDFLARE_CUSTOM_DOMAIN` 会自动推导） |
   | Variable | `CACHE_TTL_HOURS` | 可选 | 覆盖默认的 `24` 小时 R2 缓存保留时长 |
   | Variable | `MAX_CACHE_MB` | 可选 | 覆盖默认的 `100` MiB 单文件缓存上限 |
   | Variable | `CLOUDFLARE_D1_DATABASE_NAME` | 可选 | 覆盖默认 D1 名称 `douyin-share-download` |
   | Variable | `CLOUDFLARE_R2_BUCKET_NAME` | 可选 | 覆盖默认 R2 桶名 `douyin-share-download-cache` |

## 三、首次触发并验证

配置完成后，打开 GitHub 仓库的 **Actions** 页面，分别点击 **Run workflow** 手动触发一次：
- **Deploy Ubuntu Origin**
- **Deploy Cloudflare Worker**

看到两条都变为绿色后，今后每次把 PR 合并进 `main`，改动哪一端就会自动测试并发布哪一端。
