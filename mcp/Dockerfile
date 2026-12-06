# syntax=docker/dockerfile:1

# Stage 1: install dependencies and bundle the server with esbuild.
FROM node:24-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

# Copy the sources; .dockerignore keeps node_modules/dist out of the context.
COPY . ./
RUN npm run build

# Stage 2: minimal runtime image (non-root, uid/gid 1000 = node).
FROM node:24-alpine

WORKDIR /app

# The node:24-alpine base image lags behind Alpine's security point releases
# and the image is scanned by Trivy/Artifact Hub, so upgrade the OS packages at
# build time. Done early so the layer is cached across source changes; this
# stage runs as root until the USER 1000:1000 below.
RUN apk upgrade --no-cache

COPY --from=builder /app/dist ./dist

ARG RYNI_VERSION=dev
# Stamped into the runtime environment so the release workflow's shared
# build-args block (RYNI_VERSION + RYNI_COMMIT) is consumed.
ARG RYNI_COMMIT=local
ENV RYNI_VERSION=${RYNI_VERSION} \
    RYNI_COMMIT=${RYNI_COMMIT}

ENV NODE_ENV=production \
    PORT=3000 \
    MCP_DB_PATH=/data/mcp.db

# SQLite state (OAuth grants, API keys, encrypted PocketBase tokens) lives on
# the volume; the app runs as uid 1000 and must be able to write it.
RUN mkdir -p /data && chown 1000:1000 /data

USER 1000:1000

EXPOSE 3000

VOLUME ["/data"]

# busybox wget ships with the Alpine base image, so no extra apk package is
# needed for the health probe.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q --spider http://127.0.0.1:3000/healthz || exit 1

CMD ["node", "dist/server.cjs"]
