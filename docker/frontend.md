# ryni-frontend

RÝNI frontend — a SolidJS single-page app served by
`nginx-unprivileged`, which proxies `/api/`, `/t/`, `/api/realtime` and
`/_` to the PocketBase backend.

- Dashboard with time series and breakdown charts
- Site management with two tracking snippet variants (direct + same-origin proxy)
- OIDC SSO login, admin (users / settings / backups)
- MCP consent page and per-user API-key settings

## Run

```bash
docker run -p 8080:8080 \
  -e PB_URL= \
  docker.io/secanis/ryni-frontend:v0.1.0
```

`PB_URL` (optional) points at an external PocketBase origin. Leave empty
(the default) to use the same-origin `/api` proxy.

### MCP sidecar

With `RYNI_MCP_ENABLED=true` the container also proxies the MCP protocol
endpoint and OAuth discovery to a sidecar at `MCP_HOST:MCP_PORT` (default
`mcp:3000`), and advertises `RYNI_MCP_URL` in the superuser settings. The
routes are generated at start, so nothing changes when MCP is disabled.

This image is normally deployed together with `secanis/ryni-pocketbase`
(see the `ryni` Helm chart).
