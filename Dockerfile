# Use the browser revision matching the Playwright package in uv.lock.
FROM mcr.microsoft.com/playwright/python:v1.65.2-noble

WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN python -m pip install --no-cache-dir --target=/tmp/build-tools uv==0.10.9 \
    && /tmp/build-tools/bin/uv sync --locked --no-dev --no-install-project --no-cache --python "$(command -v python)" \
    && rm -rf /tmp/build-tools

COPY app.py index.html ./
ENV BROWSER_CHANNEL=chromium \
    PYTHONDONTWRITEBYTECODE=1
USER pwuser
EXPOSE 3876
CMD ["/app/.venv/bin/gunicorn", "--bind", "0.0.0.0:3876", "--workers", "2", "--threads", "2", "--timeout", "120", "app:app"]
