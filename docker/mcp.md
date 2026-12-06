# ryni-mcp

RÝNI MCP sidecar — the [Model Context Protocol](https://modelcontextprotocol.io/)
endpoint for RÝNI, served over Streamable HTTP with OAuth 2.1 and per-user
API keys.

AI clients (Claude, ChatGPT, VS Code, Cursor, scripts) use it to read visitor
statistics and instance telemetry and to manage sites. Domain data stays in
PocketBase; the sidecar talks to PocketBase on behalf of the signed-in user.

- MCP over Streamable HTTP at `/mcp`
- OAuth 2.1 (authorization code + PKCE) with protected-resource metadata
- Per-user API keys (scrypt-peppered, revocable)
- SQLite state: OAuth grants, API keys, encrypted PocketBase tokens
- **No PocketBase superuser credentials** are needed or accepted

## Requirements

A running PocketBase backend (usually `secanis/ryni-pocketbase`), reachable
from this container.

## Run

```bash
docker run -p 3000:3000 \
  -e MCP_PUBLIC_URL=https://analytics.example.com \
  -e MCP_RESOURCE_URL=https://analytics.example.com/mcp \
  -e PB_INTERNAL_URL=http://pocketbase:8090 \
  -e MCP_SECRET_KEY=change-me-32-ascii-characters-ok \
  -e MCP_API_KEY_PEPPER=change-me-too \
  -v ryni-mcp-data:/data \
  docker.io/secanis/ryni-mcp:v0.1.0
```

### Docker Compose

The repository's `docker-compose.yml` runs the sidecar as the `mcp` service and
routes `/mcp`, `/oauth/*` and the OAuth discovery documents through the frontend
container, so everything stays same-origin. Set `MCP_SECRET_KEY` and
`MCP_API_KEY_PEPPER` in `.env`, then:

```bash
docker compose up -d
```

`RYNI_MCP_ENABLED=false` leaves the sidecar unrouted. If the `mcp` container is
recreated on its own, restart `frontend` too: nginx resolves the upstream once
at startup.

## Environment

| Variable | Purpose |
|---|---|
| `MCP_PUBLIC_URL` | Browser-facing origin, used as the OAuth issuer |
| `MCP_RESOURCE_URL` | Canonical public MCP endpoint (resource identifier) |
| `PB_INTERNAL_URL` | Internal PocketBase base URL |
| `MCP_DB_PATH` | SQLite path; default `/data/mcp.db` |
| `MCP_SECRET_KEY` | 32 ASCII chars (AES-256) encrypting stored PB tokens |
| `MCP_API_KEY_PEPPER` | scrypt pepper for API-key hashes |
| `MCP_ALLOWED_ORIGINS` | Origin allowlist for `/mcp` (comma-separated; defaults to the public origin) |
| `MCP_BASIC_AUTH` | Compatibility mode: `off`, `api_key`, `password`, `both` |
| `MCP_KEY_PREFIX` | API-key prefix (default `ryni`, e.g. `ryni_pat_...`) |
| `MCP_TRUST_PROXY` | Set to `1` behind a reverse proxy / ingress |

`PORT` defaults to `3000`. The container runs as uid/gid `1000` and tolerates
a read-only root filesystem; only `/data` must be writable.

## Persistence

Mount a volume at `/data`. It holds OAuth grants and API keys; without it,
every restart forces clients to re-authorize. Keep `MCP_SECRET_KEY` stable —
rotating it invalidates stored PocketBase tokens and API keys.

## Health

`GET /healthz` returns `200` when both the SQLite store and PocketBase are reachable, `503` otherwise.

## Docs

- Documentation: <https://ryni.secanis.ch/docs/mcp/>
- Helm chart: <https://github.com/secanis/ryni/tree/main/helm/ryni>
