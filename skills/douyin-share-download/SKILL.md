---
name: douyin-share-download
description: Download Douyin (抖音) videos as MP4 files whenever the user sends a Douyin share text, v.douyin.com short link, douyin.com/video URL, or Douyin video ID using a self-hosted douyin-share-download instance (Cloudflare Worker or standalone Python origin).
---

# Douyin Video Downloader Skill

Use this skill whenever the user sends a Douyin share message, short link (`https://v.douyin.com/...`), video page URL (`https://www.douyin.com/video/...`), or Douyin video ID and wants to download the MP4 video.

## Environment Variables

Configure these before running (or substitute values provided by the user):

- `DOUYIN_DOWNLOAD_URL`: Base URL of your `douyin-share-download` instance (e.g. `https://douyin.example.com` for Cloudflare Worker, or `http://127.0.0.1:3876` for standalone origin).
- `DOUYIN_API_TOKEN` (optional): API token if the Cloudflare Worker has `API_TOKEN` enabled.
- `DOUYIN_ORIGIN_TOKEN` (optional): Origin token if calling a standalone Python origin directly with `ORIGIN_TOKEN` enabled.

## Mode 1: Using Remote MCP Server (Cloudflare Worker)

If your Agent has the `douyin-share-download` MCP server connected (`POST ${DOUYIN_DOWNLOAD_URL}/mcp`):

1. Call `download_douyin_video` with `{ "text": "<user's full share text or link>" }`.
2. Use the returned `downloadUrl` / `downloadCommand` to save the MP4 locally (if the user wants a local file) or present the direct `downloadUrl`.

## Mode 2: Cloudflare Worker Async Task API (`POST /api/v1/tasks`)

Run the following shell snippet (pass raw share text via `DOUYIN_TEXT` and optional directory via `OUT_DIR`):

```bash
set -euo pipefail

BASE_URL="${DOUYIN_DOWNLOAD_URL:?Set DOUYIN_DOWNLOAD_URL to your instance URL}"
BASE_URL="${BASE_URL%/}"
DOUYIN_TEXT='<paste user share text or link here>'
OUT_DIR="${OUT_DIR:-.}"

AUTH_ARGS=()
if [ -n "${DOUYIN_API_TOKEN:-}" ]; then
  AUTH_ARGS=(-H "Authorization: Bearer ${DOUYIN_API_TOKEN}")
fi

PAYLOAD=$(DOUYIN_TEXT="$DOUYIN_TEXT" python3 -c 'import json, os; print(json.dumps({"text": os.environ["DOUYIN_TEXT"]}))')

TASK_JSON=$(curl -fsS -X POST "${BASE_URL}/api/v1/tasks" \
  ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"} \
  -H "Content-Type: application/json" \
  -d "$PAYLOAD")

TASK_ID=$(python3 -c 'import json, sys; print(json.loads(sys.argv[1]).get("taskId", ""))' "$TASK_JSON")
STATUS=$(python3 -c 'import json, sys; print(json.loads(sys.argv[1]).get("status", ""))' "$TASK_JSON")

while [ "$STATUS" = "pending" ] || [ "$STATUS" = "processing" ]; do
  sleep 2
  TASK_JSON=$(curl -fsS "${BASE_URL}/api/v1/tasks/${TASK_ID}" ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"})
  STATUS=$(python3 -c 'import json, sys; print(json.loads(sys.argv[1]).get("status", ""))' "$TASK_JSON")
done

if [ "$STATUS" != "completed" ]; then
  echo "Download failed: $TASK_JSON" >&2
  exit 1
fi

DOWNLOAD_URL=$(python3 -c 'import json, sys; print(json.loads(sys.argv[1])["downloadUrl"])' "$TASK_JSON")
FILENAME=$(python3 -c '
import json, re, sys
data = json.loads(sys.argv[1])
vid = data["videoId"]
title = re.sub(r"[\x00-\x1f\x7f/\\:*?\"<>|]", "", (data.get("title") or "douyin")).strip()[:60] or "douyin"
print(f"{title}-{vid}.mp4")
' "$TASK_JSON")

mkdir -p "$OUT_DIR"
OUT_PATH="${OUT_DIR%/}/${FILENAME}"
curl -fL ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"} -o "$OUT_PATH" "$DOWNLOAD_URL"
echo "Saved: $OUT_PATH"
```

## Mode 3: Standalone Python Origin (`POST /download`)

If `DOUYIN_DOWNLOAD_URL` points directly to the standalone Python origin (Docker / systemd, no Cloudflare Worker):

```bash
set -euo pipefail

BASE_URL="${DOUYIN_DOWNLOAD_URL:?Set DOUYIN_DOWNLOAD_URL to your origin URL}"
BASE_URL="${BASE_URL%/}"
DOUYIN_TEXT='<paste user share text or link here>'
OUT_DIR="${OUT_DIR:-.}"

AUTH_ARGS=()
if [ -n "${DOUYIN_ORIGIN_TOKEN:-}" ]; then
  AUTH_ARGS=(-H "X-Origin-Token: ${DOUYIN_ORIGIN_TOKEN}")
fi

mkdir -p "$OUT_DIR"
HEADERS_FILE=$(mktemp)
TMP_MP4=$(mktemp "${OUT_DIR%/}/.douyin-XXXXXX.mp4")
trap 'rm -f "$HEADERS_FILE" "$TMP_MP4"' EXIT

curl -fsSL -X POST "${BASE_URL}/download" \
  ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"} \
  --data-urlencode "text=${DOUYIN_TEXT}" \
  -D "$HEADERS_FILE" \
  -o "$TMP_MP4"

FILENAME=$(python3 -c '
import re, sys
from urllib.parse import unquote
headers = {}
with open(sys.argv[1], "r", encoding="utf-8", errors="ignore") as f:
    for line in f:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()
vid = headers.get("x-video-id", "video")
title = unquote(headers.get("x-video-title", "douyin"))
title = re.sub(r"[\x00-\x1f\x7f/\\:*?\"<>|]", "", title).strip()[:60] or "douyin"
print(f"{title}-{vid}.mp4")
' "$HEADERS_FILE")

OUT_PATH="${OUT_DIR%/}/${FILENAME}"
mv "$TMP_MP4" "$OUT_PATH"
echo "Saved: $OUT_PATH"
```

## Notes

- Always pass the user's raw share text verbatim; the service extracts short links (`v.douyin.com`) and video IDs automatically.
- Only public single-video Douyin posts are supported (photo albums, livestreams, and login-gated videos are not supported).
