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
| `RYNI_MCP_ENABLED` | `true` to advertise a separately deployed MCP endpoint |
| `RYNI_MCP_URL` | Public MCP endpoint, e.g. `https://host/mcp` |

Set these in your `.env` (Docker Compose) or as container environment
variables (Helm/values.yaml).

MCP settings (`RYNI_MCP_ENABLED`, `RYNI_MCP_URL`) are normally managed by the
Helm chart; see [MCP](/docs/mcp/) for the full endpoint, authentication and
image setup.
