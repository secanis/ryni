# RÝNI

[![CI](https://github.com/secanis/ryni/actions/workflows/ci.yml/badge.svg)](https://github.com/secanis/ryni/actions/workflows/ci.yml)
[![ryni-pocketbase](https://img.shields.io/docker/v/secanis/ryni-pocketbase?sort=semver&label=pocketbase)](https://hub.docker.com/r/secanis/ryni-pocketbase)
[![ryni-frontend](https://img.shields.io/docker/v/secanis/ryni-frontend?sort=semver&label=frontend)](https://hub.docker.com/r/secanis/ryni-frontend)
[![Artifact Hub](https://img.shields.io/endpoint?url=https://artifacthub.io/badge/repository/ryni)](https://artifacthub.io/packages/helm/ryni/ryni)

Self-hosted, privacy-preserving web analytics in the spirit of Ackee — no
cookies, respects Do Not Track, built on the same stack as
[STJÓRNA](https://github.com/secanis/stjorna) (SolidJS + PocketBase).

Two integration variants, both driven by the same client script:

- **Variant A (direct)** — the script posts straight to Rýni (cross-origin).
- **Variant B (proxy)** — the script posts to your site's own origin, which
  forwards to Rýni, so adblockers see only same-origin requests and can't
  block it.

## Quick start

```bash
cp .env.example .env
# Edit .env to set PB_SECRET (32 chars: `openssl rand -hex 16`),
# PB_SUPERUSER_EMAIL / PB_SUPERUSER_PASSWORD, and for the MCP sidecar
# MCP_SECRET_KEY (32 chars) plus MCP_API_KEY_PEPPER (`openssl rand -hex 32`).
# Set RYNI_MCP_ENABLED=false to run the dashboard without MCP.

docker compose up -d

# Dashboard:  http://localhost:3000
# MCP:        http://localhost:3000/mcp
# Sign in with PB_SUPERUSER_EMAIL / PB_SUPERUSER_PASSWORD (the global admin).
```

Ports can be moved with `FRONTEND_PORT` / `PB_HOST_PORT` in `.env`; keep
`MCP_PUBLIC_URL` and `RYNI_MCP_URL` in sync with `FRONTEND_PORT`, because OAuth
tokens are bound to the public origin.

## Tracking a website

Create a site in the dashboard (Sites → Add site). You'll get two snippets.

**Variant A — direct** (script served from Rýni, posts cross-origin):

```html
<script async src="https://ryni.example/ryni.js"
        data-ryni-server="https://ryni.example"
        data-ryni-site="<tracking_id>"></script>
```

**Variant B — proxy** (script + requests stay on your own origin):

```html
<script async src="/ryni.js" data-ryni-site="<tracking_id>"></script>
```

Add `data-ryni-detailed` to re-fire on single-page-app route changes.

## Tracking an application (instance telemetry)

A second kind of target measures running installations instead of visitors. The
application posts one small JSON ping per hour — no script, no cookie, no
visitor id:

```bash
curl -X POST https://ryni.example/i/<endpoint_slug> \
  -H 'Content-Type: application/json' \
  -d '{"instance_id":"<random-uuid>","version":"1.4.2","activeUsers":12}'
```

Pings are bucketed per instance-hour (retries are idempotent). The dashboard
shows running instances, version and deployment mix, and any extra fields the
site declares. See <https://ryni.secanis.ch/docs/instance-telemetry/>.

## Telemetry

RÝNI itself sends one anonymous daily ping to RÝNI (`stats.secanis.ch`) with
its instance id, version, build and deployment kind. No names, URLs, site data
or analytics data are sent, and no IP address is stored. Disable it in
**Settings → Anonymous usage statistics**, with `RYNI_TELEMETRY=0`, or with
Helm `pocketbase.telemetry.enabled=false`. Full details:
<https://ryni.secanis.ch/docs/telemetry/>.

## Features

- Per-site dashboard: views, unique visitors, average duration, bounce rate,
  live visitors, time-series, and referrer / browser / OS / device / screen /
  page breakdowns.
- Multiple websites and applications, each with its own tracking id.
- **Instance telemetry**: running-instance count, version mix and per-instance
  state for self-hosted applications (one hourly ping, no cookies).
- Per-site permissions: **viewer** (read) and **manager** (read, configure,
  share, delete); any user can create a site and becomes its manager.
- Optional **MCP endpoint** for AI clients: read stats and telemetry, create
  and manage sites, OAuth 2.1 and per-user API keys, no superuser access.
- One **global admin** (PocketBase superuser): user management, OIDC/SSO,
  backups.
- Self-service password changes under Settings → Password, for users and the
  global admin alike.
- SSO via OIDC.
- Scheduled + manual backups.
- **Activity & audit trail**: who changed what, with field-level diffs, MCP
  calls tagged separately, and configurable retention.
- No cookies, no raw IP storage, honors Do Not Track.
- Configurable privacy tiers (Standard / Session / Minimal) with generated GDPR
  disclosure text and an optional banner.

## Documentation

Full operator docs — configuration, environment variables, Helm, the Variant B
proxy setup, SSO and backups, and development — live at
<https://ryni.secanis.ch/docs/>.

## License

[AGPL-3.0-or-later](LICENSE)
