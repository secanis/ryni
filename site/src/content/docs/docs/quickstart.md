---
title: Quick start
description: Run Rýni with Docker Compose.
---

The fastest way to run Rýni is with Docker Compose.

## 1. Copy and edit the environment file

```bash
cp .env.example .env
```

Set `PB_SECRET` (exactly 32 ASCII chars — `openssl rand -hex 16`),
`PB_SUPERUSER_EMAIL` / `PB_SUPERUSER_PASSWORD`, and for the MCP sidecar
`MCP_SECRET_KEY` (32 chars) plus `MCP_API_KEY_PEPPER` (`openssl rand -hex 32`).
Set `RYNI_MCP_ENABLED=false` if you do not want the MCP endpoint.

## 2. Start the stack

```bash
docker compose up -d
```

## 3. Sign in

Open the dashboard:

```text
http://localhost:3000
```

The MCP endpoint lives at `/mcp` on the same origin. Ports can be changed with
`FRONTEND_PORT` / `PB_HOST_PORT`; keep `MCP_PUBLIC_URL` and `RYNI_MCP_URL` in
sync with `FRONTEND_PORT`.

Sign in with `PB_SUPERUSER_EMAIL` / `PB_SUPERUSER_PASSWORD` — that's the
global admin, created on first boot.

Next: [create a site and start tracking](/docs/tracking/), or
[add an application](/docs/instance-telemetry/) and send it a ping.
