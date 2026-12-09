---
title: MCP
description: Connect AI clients to Rýni over the Model Context Protocol.
---

RÝNI can expose an MCP endpoint so AI clients (Claude, ChatGPT, VS Code,
Cursor, scripts) can read visitor statistics and instance telemetry, and
create or manage sites. The endpoint is served by a small sidecar deployed in
the same Helm release as PocketBase and the frontend.

:::caution
The service code and Helm wiring are in place. The public
`docker.io/secanis/ryni-mcp` repository is still awaiting its first release
tag; until an image is published, enabling `mcp.enabled` leaves the
Deployment in `ImagePullBackOff`.
:::

## Enable it

```bash
helm upgrade --install ryni ryni/ryni \
  --set ingress.hosts[0].host=analytics.example.com \
  --set mcp.enabled=true
```

The public endpoint is derived as `https://<ingress host>/mcp`. Override it
when you serve MCP from another origin:

```bash
--set mcp.url=https://mcp.example.com/mcp
```

With the flag off, the superuser **Settings** page says MCP is not available.

## What the chart deploys

| Resource | Purpose |
|---|---|
| MCP Deployment | Node sidecar; MCP protocol + OAuth + API keys |
| MCP Service | ClusterIP on port 3000 |
| MCP PVC | 1Gi SQLite state: OAuth grants, API keys, encrypted PB tokens, audit |
| MCP Secret | `MCP_SECRET_KEY` (32 ASCII chars, AES-256) + `MCP_API_KEY_PEPPER` |
| nginx routes | `/mcp`, `/mcp/healthz`, `/oauth/*`, OAuth well-known paths |
| NetworkPolicy | frontend and Helm test pod → MCP; MCP → PocketBase |
| Helm test | checks MCP `/healthz` |

The MCP PVC and Secret are annotated `helm.sh/resource-policy: keep`, so
`helm uninstall` does not erase OAuth grants or API keys. Keep
`MCP_SECRET_KEY` stable: rotating it invalidates stored PocketBase tokens and
API keys.

## How it works

```text
MCP client / browser
        |
        | HTTPS, same origin
        v
frontend nginx ── /mcp, /oauth/*, /.well-known/* ──> MCP sidecar
        |                                                 |
        | /api/*, /t/*, /i/*                              | PB HTTP API
        v                                                 v
    PocketBase  <─────────────────────────────────────────+
    (rules are the only authorization source)
```

The sidecar is deliberately a façade over the existing PocketBase HTTP API,
not a second data layer:

- MCP requests resolve to one PocketBase user.
- Domain calls use that user's PocketBase token; collection rules and the
  existing site-role checks decide access.
- The sidecar never receives a superuser credential and never exposes raw
  collections, SQL, user management or backup settings.
- OAuth grants, API keys, encrypted PocketBase tokens and the audit log live
  in the sidecar's own SQLite database, backed up with the MCP PVC.
- OAuth scopes are intersected with the user's current PB role; a viewer with
  an `mcp:write` token still cannot write.
- Superusers are excluded: MCP login uses the `users` collection, not
  `_superusers`.

The MCP transport is Streamable HTTP (`POST /mcp`). The current official
TypeScript SDK supports protocol revisions through 2025-11-25, so the sidecar
targets that revision and keeps compatibility with 2025-06-18
initialize-based clients. Move the version constant when the SDK adds
2026-07-28 transport support.

### Why a sidecar

PocketBase is an excellent identity source and policy engine, but it is not an
OAuth 2.1 authorization server for third-party clients and does not issue
scoped API keys. Implementing MCP inside PB JSVM hooks would mean hand-writing
JSON-RPC, SSE, OAuth, CIMD/DCR and PKCE in Goja. The Node sidecar uses the
official MCP SDK and a dedicated OAuth library while keeping PB untouched and
authoritative.

The trade-off is one more container, a small PVC and a Secret. It is worth it:
a generic "PocketBase proxy" MCP server would turn a read analytics tool into
an admin API.

## Authentication

### OAuth 2.1 (preferred)

The sidecar is an OAuth 2.1 authorization server for MCP clients:

- Protected Resource Metadata (RFC 9728) and Authorization Server Metadata
  (RFC 8414) under `/.well-known/`.
- Authorization code + PKCE (S256), resource indicators (RFC 8707), refresh
  tokens, revocation.
- Client ID Metadata Documents preferred, Dynamic Client Registration as the
  compatibility fallback.
- The consent screen delegates login to PocketBase, so password, OIDC/SSO and
  MFA keep working exactly as in the dashboard.

Scopes:

| Scope | Allows |
|---|---|
| `mcp:read` | List/get sites, visitor stats, live visitors, instance telemetry |
| `mcp:write` | Create and update sites |
| `mcp:delete` | Delete sites |
| `offline_access` | Refresh token |

### Personal API keys

For scripts and clients without OAuth. Create them under **Settings → API
keys** (available to every signed-in user). Keys are per user, revocable,
scoped, optionally restricted to selected sites, and can expire. They are
stored as a lookup prefix plus a peppered scrypt hash; the full key is shown once. The same
key can be sent as `Authorization: Bearer` or as the password in HTTP Basic
auth. Keys inherit your current site permissions and cannot exceed them.

### Basic auth

Basic auth is a compatibility fallback, not a new identity system. Modes are
controlled by `mcp.basicAuth`:

| Mode | Credentials |
|---|---|
| `api_key` (default) | username ignored, password = API key |
| `password` | PocketBase email + password, verified per request (opt-in) |
| `both` | try API key, then password |
| `off` | reject Basic auth |

OAuth remains the recommended flow. Password mode requires HTTPS, aggressive
rate limiting and user education.

### No superuser access

MCP logins use the PocketBase `users` collection only. The sidecar calls
PocketBase as the signed-in user; it never receives a superuser credential.
PB collection rules and the existing site-role checks remain the only
authorization source. A token cannot see a site the user cannot see in the
dashboard.

## Tools

| Tool | Scope | Purpose |
|---|---|---|
| `sites_list` | `mcp:read` | Sites visible to the user |
| `sites_get` | `mcp:read` | Site config, kind, declared fields |
| `sites_create` | `mcp:write` | Create a website or application target |
| `sites_update` | `mcp:write` | Name, origins, privacy, labels, fields |
| `sites_delete` | `mcp:delete` | Delete a site; requires exact `confirm_name` |
| `stats_visitors` | `mcp:read` | Views, visitors, duration, bounce, breakdowns |
| `stats_live` | `mcp:read` | Current visitor window |
| `telemetry_stats` | `mcp:read` | Instances, versions, deployments, extras |
| `telemetry_instances` | `mcp:read` | List/filter running instances |
| `telemetry_instance` | `mcp:read` | One instance by id |

Deliberately absent: user management, OIDC/backup settings, raw collection
access, SQL, and superuser operations.

## Activity

MCP traffic appears on the dashboard **Activity** page under the `MCP` badge:

- **Writes** — `sites_create`, `sites_update` and `sites_delete` are recorded as
  change events, with a field-level before/after diff for updates.
- **Reads** — `sites_list`, `sites_get`, the stats tools and the telemetry tools
  are recorded as `mcp.<tool>` rows (for example `mcp.stats_visitors`), so a
  burst of reads is explainable. Site-scoped reads carry the site.

API-key creation and revocation are recorded by the sidecar too, but as the
human acts in the dashboard they show the **Dashboard** badge, not `MCP`.

The feed also covers dashboard actions (sites, users, settings, backups and
API keys), so one list explains who did what. Events record the actor, the
site and the changed fields *where applicable*: users and settings have no
site, and create, delete and read events carry no diff. They never contain
secrets: passwords are only detected by presence, settings events carry a
marker rather than values, and API keys/tokens are never included. A daily
03:00 prune deletes events older than `RYNI_ACTIVITY_RETENTION_DAYS` (default
90 days, Helm `pocketbase.activityRetentionDays`).

## Superuser status

**Settings → MCP integration** shows:

- **MCP is not available on this instance** when `mcp.enabled=false`.
- A warning when MCP is enabled but no endpoint URL can be derived.
- The endpoint plus a copy button and a live health badge when enabled.

The health badge calls `/mcp/healthz`, which nginx proxies to the sidecar's
`/healthz`.

## Image and Docker Hub

The public repository exists at
<https://hub.docker.com/r/secanis/ryni-mcp> and the chart expects:

```text
docker.io/secanis/ryni-mcp:<release tag>
```

It is currently empty and awaits its first push. No `imagePullSecrets` are
needed for a public repository. If the image lives elsewhere, set:

```bash
--set mcp.image.repository=registry.example.com/team/ryni-mcp \
--set mcp.image.tag=v1.2.3
```

The release pipeline should build and push the image with the same tag as the
RÝNI release. CI needs Docker Hub credentials (for example
`DOCKERHUB_USERNAME` and a `DOCKERHUB_TOKEN` access token as repository
secrets); never commit them.

### Image contract

The sidecar image must:

- listen on `:3000` (the chart's probes and proxy use that port);
- answer `GET /healthz` with `200` when the database and PocketBase are
  reachable;
- serve the MCP endpoint at `POST /mcp` and OAuth routes under `/oauth/`;
- keep state at `MCP_DB_PATH` (`/data/mcp.db`) and tolerate a read-only root
  filesystem with `/tmp` writable;
- run as uid/gid `1000` (the chart's security context);
- read `MCP_PUBLIC_URL`, `MCP_RESOURCE_URL`, `MCP_ALLOWED_ORIGINS`,
  `PB_INTERNAL_URL`, `MCP_BASIC_AUTH`, `MCP_KEY_PREFIX`, `MCP_SECRET_KEY`,
  `MCP_API_KEY_PEPPER` and `MCP_TRUST_PROXY` from the environment.

## Backup and recovery

Back up the MCP PVC together with PocketBase. Restore order: PocketBase first,
MCP second. Losing the MCP database logs out MCP clients and invalidates API
keys, but does not touch analytics data. Deleting only the MCP PVC/Secret and
restarting is a clean MCP reset.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Settings says MCP is not available | `mcp.enabled=false` |
| Settings says enabled but no URL | `ingress.enabled=false` and no `mcp.url` |
| Health badge says Not reachable | sidecar not ready, wrong image tag, or `/healthz` failing |
| `ImagePullBackOff` | `ryni-mcp` image/tag not published or private without pull secret |
| MCP client gets 404 | request path is not `/mcp` |
| 502 from `/mcp` | nginx route exists but the sidecar pod is down |
| 401 after changing secrets | `MCP_SECRET_KEY` rotated; re-authorize clients/recreate API keys |

Check the sidecar directly:

```bash
kubectl -n ryni port-forward svc/ryni-mcp 3000:3000
curl -fsS http://127.0.0.1:3000/healthz
```

Check the public proxy:

```bash
curl -fsS https://analytics.example.com/mcp/healthz
```

## Related

- [Helm chart](/docs/helm/)
- [Configuration](/docs/configuration/)
- [MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
