# Norsona server image (docs/archive/server-platform-m0.md M2-1).
#
#   podman build --format docker -t norsona \
#     --build-arg NORSONA_COMMIT=$(git rev-parse HEAD) \
#     --build-arg NORSONA_BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ) .
#
# (--format docker keeps the HEALTHCHECK, which Podman drops from OCI images.)
#
# Runs as uid 1000 with a read-only root filesystem. Everything it writes goes
# to three volumes:
#   /data    art cache, logs, backups (keep and back up)
#   /cache   HLS sessions, temporary files (disposable)
#   /models  analysis models, downloaded and verified on first start
# Music is mounted read-only at the same absolute paths as before, so track
# ids stay valid. The database runs outside the image (NORSONA_DB_MANAGED=external).
#
# linux/amd64 only: the pinned Essentia build exists for CPython 3.14 on x86_64.

ARG NODE_IMAGE=docker.io/library/node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6
ARG DEBIAN_IMAGE=docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.11.6@sha256:b1e699368d24c57cda93c338a57a8c5a119009ba809305cc8e86986d4a006754

# ── Web app and compiled server ─────────────────────────────────────────
FROM ${NODE_IMAGE} AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN VITE_CONFIG_NATIVE_IGNORE_WARNING=true npx vite build \
 && npm run build:server \
 && npm prune --omit=dev --no-audit --no-fund

# ── Python for analysis ─────────────────────────────────────────────────
FROM ${UV_IMAGE} AS uv
FROM ${DEBIAN_IMAGE} AS python
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_PYTHON_INSTALL_DIR=/opt/python UV_NO_CACHE=1
COPY server/workers/requirements.txt /tmp/requirements.txt
RUN uv venv --python 3.14 /opt/venv \
 && uv pip install --python /opt/venv/bin/python --require-hashes -r /tmp/requirements.txt

# ── Runtime ─────────────────────────────────────────────────────────────
FROM ${DEBIAN_IMAGE} AS runtime
ARG NODE_IMAGE

# ffmpeg for decoding, HLS and loudness; the PostgreSQL 16 client from PGDG
# for backups (pg_dump/pg_restore match the database's major version); tini
# as PID 1 to forward signals and reap the processes workers leave behind.
# The upgrade takes Debian's security fixes released since the pinned base
# image was built (Debian publishes new slim images about once a month).
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends ca-certificates ffmpeg tini postgresql-common \
 && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
 && apt-get install -y --no-install-recommends postgresql-client-16 \
 && apt-get purge -y --auto-remove postgresql-common \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/* \
 && groupadd --gid 1000 norsona \
 && useradd --uid 1000 --gid 1000 --home-dir /data --no-create-home --shell /usr/sbin/nologin norsona \
 && mkdir -p /data /cache /models \
 && chown 1000:1000 /data /cache /models

COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=python /opt/python /opt/python
COPY --from=python /opt/venv /opt/venv

WORKDIR /app
COPY --from=build /src/package.json ./package.json
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
COPY --from=build /src/dist-server ./dist-server
COPY --from=build /src/server/data ./server/data
COPY --from=build /src/server/workers/extractor.py ./server/workers/extractor.py
COPY deploy/healthcheck.mjs ./healthcheck.mjs

ARG NORSONA_COMMIT=""
ARG NORSONA_BUILD_DATE=""
ARG NORSONA_VERSION=""
RUN printf '{"commit":"%s","buildDate":"%s"}\n' "$NORSONA_COMMIT" "$NORSONA_BUILD_DATE" > /app/build-info.json

ENV NODE_ENV=production \
    PORT=3001 \
    NORSONA_DB_MANAGED=external \
    NORSONA_CONTAINER=1 \
    NORSONA_DATA_DIR=/data \
    NORSONA_CACHE_DIR=/cache \
    NORSONA_MODELS_DIR=/models \
    NORSONA_PYTHON=/opt/venv/bin/python \
    TMPDIR=/cache/tmp \
    HOME=/data \
    PYTHONDONTWRITEBYTECODE=1

LABEL org.opencontainers.image.title="Norsona" \
      org.opencontainers.image.description="Self-hosted music server" \
      org.opencontainers.image.source="https://github.com/destroptor-spec/norsona" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.version="${NORSONA_VERSION}" \
      org.opencontainers.image.revision="${NORSONA_COMMIT}" \
      org.opencontainers.image.created="${NORSONA_BUILD_DATE}" \
      org.opencontainers.image.base.name="${NODE_IMAGE}"

USER 1000:1000
VOLUME ["/data", "/cache", "/models"]
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "/app/healthcheck.mjs"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--enable-source-maps", "dist-server/server/index.js"]
