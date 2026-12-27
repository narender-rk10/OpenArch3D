# F-278: the whole studio in one image. "docker compose up -d" builds and starts it.
FROM ghcr.io/astral-sh/uv:0.9 AS uv

FROM node:22-bookworm-slim
# Chromium, for the AI to look at pictures of its own designs; lsof, to find the AI gateway's process; fonts for them.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-noto-core lsof ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*
COPY --from=uv /uv /usr/local/bin/uv
RUN corepack enable && mkdir -p /app /data && chown node:node /app /data

USER node
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 UV_NO_CACHE=1
# The packages first: they change less often than the code, so a second build is quick.
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY --chown=node:node . .
RUN pnpm install --frozen-lockfile --offline
# LiteLLM, the one gateway to every AI provider. The studio starts it, with the keys from its Settings page.
RUN node_modules/.bin/tsx --conditions=workspace-source scripts/litellm.ts install && test -x .tools/litellm/bin/python
RUN cd apps/studio && npx vite build

ENV OPENARCH3D_CONTAINER=1 \
    OPENARCH3D_STUDIO_HOST=0.0.0.0 \
    OPENARCH3D_STUDIO_PORT=3200 \
    OPENARCH3D_DATA_DIR=/data \
    OPENARCH3D_ASSET_CACHE_DIR=/data/asset-cache \
    CHROME_PATH=/usr/bin/chromium
VOLUME /data
EXPOSE 3200
HEALTHCHECK --interval=15s --timeout=5s --start-period=90s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3200/api/status').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["tini", "--"]
CMD ["node_modules/.bin/tsx", "--conditions=workspace-source", "scripts/studio.ts"]
