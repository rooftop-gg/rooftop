# Multi-stage standalone self-hosted Rooftop server image.
# Bundles the server, embedded web client, and LiveKit SFU into one binary.
FROM oven/bun:1-debian AS builder
WORKDIR /app

COPY package.json package-lock.json* bun.lock* ./
RUN bun install --ignore-scripts

COPY . .
RUN bun tools/media.ts && bun tools/build-server.ts && test -s dist/rooftop-server

FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN useradd --system --home /data --shell /usr/sbin/nologin rooftop && mkdir -p /data && chown rooftop:rooftop /data

COPY --from=builder /app/dist/rooftop-server /usr/local/bin/rooftop-server
COPY --from=builder /app/LICENSE /app/NOTICE /usr/local/share/doc/rooftop/
COPY --from=builder /app/dist/server-web/THIRD-PARTY-LICENSES.txt /usr/local/share/doc/rooftop/THIRD-PARTY-LICENSES.txt
COPY --from=builder /app/LICENSES /usr/local/share/doc/rooftop/LICENSES
RUN chmod 755 /usr/local/bin/rooftop-server

USER rooftop
WORKDIR /data
ENV HOST=0.0.0.0 \
    PORT=4300 \
    ROOFTOP_DATA=/data \
    ROOFTOP_LANG=en \
    ROOFTOP_MEDIA_TCP=7881 \
    ROOFTOP_MEDIA_UDP=7882

EXPOSE 4300/tcp 7881/tcp 7882/udp
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:4300/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/rooftop-server"]
