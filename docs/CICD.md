# Automated CI/CD Pipeline

English | [简体中文](CICD.zh-CN.md)

This repository includes three GitHub Actions workflows for automated testing and deployment:

- **[CI](../.github/workflows/ci.yml)**: Runs Python origin tests and Cloudflare Worker typecheck/tests/bundle dry-run on every pull request and push to `main`.
- **[Deploy Ubuntu Origin](../.github/workflows/deploy-origin.yml)**: Verifies the Python origin on GitHub-hosted Ubuntu, then runs [`scripts/deploy-origin.sh`](../scripts/deploy-origin.sh) on your Ubuntu server via a **GitHub Self-Hosted Runner** (no public SSH port or SSH private key required).
- **[Deploy Cloudflare Worker](../.github/workflows/deploy-cloudflare.yml)**: Runs tests, applies D1 database migrations, deploys the Worker to Cloudflare, and optionally checks `/healthz`.

> **Safety for public repositories**: Automatic deploys on `push` to `main` are gated by repository variables (`ENABLE_ORIGIN_DEPLOY=true` and `ENABLE_CLOUDFLARE_DEPLOY=true`), and the self-hosted runner is **never** triggered by `pull_request` events.

## 1. Set Up Ubuntu Auto-Deploy (Self-Hosted Runner + Docker Compose)

Run these one-time steps on your Ubuntu server where Docker Compose is installed:

1. **Ensure the runner user can run `docker compose` without `sudo`**:
   ```sh
   sudo usermod -aG docker "$USER"
   # Log out and log back in (or reboot) so group membership takes effect
   ```
2. **Prepare `.env` in your repository directory** (default `$HOME/douyin-share-download`; if your repo lives elsewhere, set the `ORIGIN_DEPLOY_DIR` variable in Step 4):
   ```sh
   cd ~/douyin-share-download
   cat <<'EOF' >> .env
   ORIGIN_TOKEN=replace-with-a-long-random-secret
   EOF
   ```
   Also make sure your Cloudflare Tunnel forwards your origin hostname (e.g. `https://origin-douyin.example.com`) to `http://127.0.0.1:3876` (or your custom `PORT`).
3. **Install the GitHub Self-Hosted Runner as a systemd service**:
   - Open your repository on GitHub -> **Settings -> Actions -> Runners -> New self-hosted runner -> Linux**.
   - Follow the download commands shown there, and when running `./config.sh`, add the **`douyin-origin`** label:
     ```sh
     ./config.sh --url https://github.com/yuesh1/douyin-share-download --token <TOKEN_FROM_GITHUB> --labels douyin-origin
     sudo ./svc.sh install
     sudo ./svc.sh start
     ```
4. **Enable automatic Ubuntu deploys in GitHub**:
   Go to **Settings -> Secrets and variables -> Actions -> Variables** (or run via `gh`):
   ```sh
   gh variable set ENABLE_ORIGIN_DEPLOY --body "true"
   # Optional: only needed if your repo on Ubuntu is NOT at $HOME/douyin-share-download
   gh variable set ORIGIN_DEPLOY_DIR --body "/path/to/douyin-share-download"
   ```

## 2. Set Up Cloudflare Auto-Deploy (Worker + D1 + R2)

1. **Create Cloudflare resources once** (from `cloudflare/` on any machine with `wrangler`):
   ```sh
   cd cloudflare
   npm install
   npx wrangler login
   npx wrangler d1 create douyin-share-download
   npx wrangler r2 bucket create douyin-share-download-cache
   ```
   Note the printed `database_id` (UUID).
2. **Set runtime secrets on your Cloudflare Worker once**:
   ```sh
   npx wrangler secret put ORIGIN_URL
   npx wrangler secret put ORIGIN_TOKEN
   # Optional built-in passcode protection:
   npx wrangler secret put APP_PASSWORD
   # Optional Cloudflare Access Service Token for your Tunnel origin:
   # npx wrangler secret put CF_ACCESS_CLIENT_ID
   # npx wrangler secret put CF_ACCESS_CLIENT_SECRET
   ```
3. **Create a Cloudflare API Token** in Cloudflare Dashboard -> **My Profile -> API Tokens -> Create Token** with permissions:
   - `Account` -> `Workers Scripts` -> `Edit`
   - `Account` -> `D1` -> `Edit`
   - `Account` -> `Workers R2 Storage` -> `Edit`
4. **Add GitHub Secrets & Variables** (**Settings -> Secrets and variables -> Actions**):

   | Kind | Name | Required | Description |
   | --- | --- | --- | --- |
   | Secret | `CLOUDFLARE_API_TOKEN` | Yes | Cloudflare API Token created above |
   | Secret | `CLOUDFLARE_ACCOUNT_ID` | Yes | Your Cloudflare Account ID |
   | Variable | `CLOUDFLARE_D1_DATABASE_ID` | Yes | D1 `database_id` UUID (injected at deploy time so you don't need to commit it to `wrangler.toml`) |
   | Variable | `ENABLE_CLOUDFLARE_DEPLOY` | Yes | Set to `true` to auto-deploy on pushes to `main` |
   | Variable | `CLOUDFLARE_CUSTOM_DOMAIN` | Optional | Worker custom domain (e.g. `douyin.example.com`), injected as `custom_domain = true` at deploy time (requires Zone `Workers Routes: Edit`, `DNS: Edit`, `Zone: Read` on the API Token) |
   | Variable | `CLOUDFLARE_WORKER_URL` | Optional | Deployed URL (e.g. `https://douyin.example.com`) for post-deploy `/healthz` smoke test (automatically inferred if `CLOUDFLARE_CUSTOM_DOMAIN` is set) |
   | Variable | `CACHE_TTL_HOURS` | Optional | Override default `24` hour R2 cache TTL |
   | Variable | `MAX_CACHE_MB` | Optional | Override default `100` MiB max cached MP4 size |
   | Variable | `CLOUDFLARE_D1_DATABASE_NAME` | Optional | Override default `douyin-share-download` |
   | Variable | `CLOUDFLARE_R2_BUCKET_NAME` | Optional | Override default `douyin-share-download-cache` |

## 3. Trigger Your First Deployment

After completing setup, open the **Actions** tab on GitHub and click **Run workflow** on:
- **Deploy Ubuntu Origin**
- **Deploy Cloudflare Worker**

From then on, every merge into `main` will automatically test and deploy the changed components.
