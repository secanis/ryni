---
title: Configuration
description: Environment variables that configure a Rýni instance.
---

| Variable | Purpose |
|----------|---------|
| `PB_SECRET` | Encryption key (exactly 32 ASCII chars) |
| `PB_SUPERUSER_EMAIL` / `PB_SUPERUSER_PASSWORD` | First global admin (created on first boot) |
| `PB_AUTOMIGRATE` | Run migrations on start (default `true`) |
| `PB_SUPERUSER_IPS` | Superuser IP allowlist |
| `RYNI_BACKUP_INTERVAL` | Cron expression for scheduled backups (empty = off) |
| `RYNI_MCP_ENABLED` | `true` to route and advertise the MCP sidecar |
| `RYNI_MCP_URL` | Public MCP endpoint, e.g. `https://host/mcp` |
| `MCP_PUBLIC_URL` | Public origin used as the OAuth issuer (Compose) |
| `MCP_SECRET_KEY` | 32 ASCII chars encrypting stored PocketBase tokens |
| `MCP_API_KEY_PEPPER` | Pepper for API-key hashes |
| `RYNI_ACTIVITY_RETENTION_DAYS` | Activity/audit retention in days (default `90`) |
| `FRONTEND_PORT` / `PB_HOST_PORT` | Host ports for the Compose stack |

Set these in your `.env` (Docker Compose) or as container environment
variables (Helm/values.yaml).

MCP settings (`RYNI_MCP_ENABLED`, `RYNI_MCP_URL`) are normally managed by the
Helm chart; see [MCP](/docs/mcp/) for the full endpoint, authentication and
image setup.
