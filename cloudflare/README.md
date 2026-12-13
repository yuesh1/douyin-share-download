# Cloudflare Hybrid Deployment (Worker + D1 + R2)

English | [简体中文](README.zh-CN.md)

Run the web UI, download history, and temporary video cache on Cloudflare's free tier while keeping browser-based Douyin resolution on your self-hosted Docker or Linux instance (exposed via Cloudflare Tunnel).

## Architecture

- **Cloudflare Worker (`src/`)**: Serves the web UI, optional passcode login (`APP_PASSWORD`), download history API, and video streaming endpoints.
- **Cloudflare D1 (`DB`)**: Stores download history (`video_id`, title, size, download count, timestamps, and cache status).
- **Cloudflare R2 (`VIDEO_CACHE`)**: Temporarily caches MP4 files (default **24 hours**, configurable via `CACHE_TTL_HOURS`) with zero egress fees and HTTP `Range` support.
- **Self-hosted origin (`../app.py`)**: Called only on cache miss (and as a short-link fallback via `/api/resolve`) over Cloudflare Tunnel, authenticated with `ORIGIN_TOKEN` (and optional Cloudflare Access Service Token).
- **Automatic cleanup**: An hourly Cron Trigger (`0 * * * *`) removes expired MP4 objects from R2 while keeping the history entry in D1. You can also configure an R2 Object Lifecycle Rule (1-day expiration on prefix `videos/`) as a backup.

## 1. Prepare Your Self-Hosted Origin

Set a shared secret `ORIGIN_TOKEN` on your self-hosted Docker or systemd instance so only your Worker can call `/download` and `/api/resolve`.

- **Docker Compose**: add `ORIGIN_TOKEN=<random-secret>` to `.env` in the repository root and run `docker compose up -d --build`.
- **systemd**: add `Environment=ORIGIN_TOKEN=<random-secret>` under `[Service]` in `douyin-share-download.service`, then reload and restart.

Expose `http://127.0.0.1:3876` via [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) (for example, `https://origin-douyin.example.com`). Optionally add a Cloudflare Access Service Token policy on that hostname for defense in depth.

## 2. Create D1 Database & R2 Bucket

From the `cloudflare/` directory:

```sh
npm install
npx wrangler login

# Create D1 database and copy the printed database_id into wrangler.toml
npx wrangler d1 create douyin-share-download

# Create R2 bucket (optional: also add a 1-day lifecycle rule on prefix `videos/` in the dashboard)
npx wrangler r2 bucket create douyin-share-download-cache
```

Update `database_id` in [`wrangler.toml`](wrangler.toml), then apply the D1 schema:

```sh
npm run db:migrate:remote
```

## 3. Configure Secrets & Deploy

```sh
# Required: URL of your self-hosted origin (Cloudflare Tunnel URL)
npx wrangler secret put ORIGIN_URL

# Recommended: must match ORIGIN_TOKEN on your self-hosted origin
npx wrangler secret put ORIGIN_TOKEN

# Recommended: API token protecting /api/v1/* async task endpoints (Authorization: Bearer or X-API-Key)
npx wrangler secret put API_TOKEN

# Recommended: set a passcode to enable built-in login protection.
# Note: when API_TOKEN is configured without APP_PASSWORD, web routes fail closed (401) unless ALLOW_PUBLIC_WEB=true.
npx wrangler secret put APP_PASSWORD

# Optional: only needed if your Tunnel origin is protected by a Cloudflare Access Service Token
npx wrangler secret put CF_ACCESS_CLIENT_ID
npx wrangler secret put CF_ACCESS_CLIENT_SECRET
```

Deploy the Worker:

```sh
npm run deploy
```

## Configuration Variables (`wrangler.toml`)

| Variable | Default | Description |
| --- | --- | --- |
| `CACHE_TTL_HOURS` | `24` | Hours to retain cached MP4 files in R2 before expiry and Cron cleanup |
| `MAX_CACHE_MB` | `100` | Maximum single MP4 size (MiB) eligible for R2 caching; larger videos stream directly (`X-Cache: BYPASS`) |

## Local Development & Testing

```sh
cp .dev.vars.example .dev.vars
# Ensure local Python origin is running on http://127.0.0.1:3876
npm run db:migrate:local
npm run dev
```

Run typechecks and unit tests:

```sh
npm run typecheck
npm test
```
