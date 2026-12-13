#!/usr/bin/env bash
set -euo pipefail

DEPLOY_DIR="${ORIGIN_DEPLOY_DIR:-$HOME/douyin-share-download}"
REPO_URL="${ORIGIN_REPO_URL:-https://github.com/yuesh1/douyin-share-download.git}"

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is not installed or not on PATH." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Error: docker compose plugin is not available." >&2
  exit 1
fi

if [ ! -d "$DEPLOY_DIR/.git" ]; then
  echo "Cloning $REPO_URL into $DEPLOY_DIR ..."
  mkdir -p "$(dirname "$DEPLOY_DIR")"
  git clone --branch main --single-branch "$REPO_URL" "$DEPLOY_DIR"
else
  echo "Updating repository in $DEPLOY_DIR ..."
  git -C "$DEPLOY_DIR" fetch origin main
  git -C "$DEPLOY_DIR" checkout main
  git -C "$DEPLOY_DIR" pull --ff-only origin main
fi

cd "$DEPLOY_DIR"

echo "Building and restarting Docker Compose service ..."
docker compose up -d --build

PORT="3876"
if [ -f .env ]; then
  ENV_PORT="$({ grep -E '^[[:space:]]*PORT=' .env || true; } | tail -n 1 | cut -d= -f2- | tr -d '[:space:]"'\''')"
  if [[ "$ENV_PORT" =~ ^[0-9]+$ ]]; then
    PORT="$ENV_PORT"
  fi
fi

HEALTH_URL="http://127.0.0.1:${PORT}/healthz"
echo "Waiting for $HEALTH_URL to become ready ..."
for attempt in $(seq 1 15); do
  if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null; then
    echo "Origin service is healthy at $HEALTH_URL (attempt $attempt)."
    docker compose ps
    exit 0
  fi
  sleep 2
done

echo "Error: Origin service failed health check at $HEALTH_URL." >&2
docker compose logs --tail=50 >&2 || true
exit 1
