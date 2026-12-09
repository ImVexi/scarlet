# Headless Scarlet engine + browser gateway (Hermes fork). Build context: repo root.
FROM node:22-bookworm
# IPv6 routes are broken on this host: force IPv4 for apt and Node during build.
RUN echo 'Acquire::ForceIPv4 "true";' > /etc/apt/apt.conf.d/99ipv4
ENV NODE_OPTIONS=--dns-result-order=ipv4first
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg chromium fonts-liberation ca-certificates curl \
      build-essential python3 bubblewrap socat \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build \
    && pnpm store prune || true
ENV SCARLET_CHROME=/usr/bin/chromium SCARLET_DATA=/data SCARLET_HOST=0.0.0.0 SCARLET_PORT=4000 \
    SCARLET_TELEMETRY_ENABLED=false SCARLET_OFFLINE=1 NODE_ENV=production
EXPOSE 4000
CMD ["node","apps/server/dist/cli.js","serve"]
