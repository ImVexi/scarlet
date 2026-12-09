# Headless Scarlet engine + browser UI (Hermes fork). Build context: repo root.
#
#   docker build --network host -f deploy/Dockerfile -t scarlet-hermes:latest .
#
# The host's Docker bridge can't carry large TCP responses (apt and downloads stall), so builds and the running
# container use host networking. The engine binds loopback; the gateway is the LAN door.
# Slim base: the host's root filesystem is small, and the engine needs no compiler or desktop browser.
FROM node:22-bookworm-slim
# IPv6 routes are broken on this host: force IPv4 for apt during the build.
RUN printf 'Acquire::ForceIPv4 "true";\nAPT::Sandbox::User "root";\n' > /etc/apt/apt.conf.d/99hermes
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg ca-certificates curl socat bubblewrap \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile \
    && pnpm build \
    && pnpm --filter @scarlet/web build
ENV SCARLET_DATA=/data SCARLET_HOST=127.0.0.1 SCARLET_PORT=8732 \
    SCARLET_TELEMETRY_ENABLED=false SCARLET_OFFLINE=1 NODE_ENV=production
EXPOSE 8732
CMD ["node","apps/server/dist/cli.js","serve"]
