---
title: Telemetry
description: What a Rýni instance sends to the anonymous usage statistics endpoint, and how to turn it off.
---

Rýni reports its own running installations to a Rýni instance so the
maintainer can see how many installations are running and on which versions.
It is **on by default** and can be turned off by an admin.

## What is sent

Once a day, the PocketBase backend posts a small JSON payload to:

```text
https://stats.secanis.ch/i/nvwjqfjw
```

```json
{
  "instance_id": "6f1c1a3e7d9b4c2b9c1e0b2a4f5d6e70",
  "version": "v1.5.1",
  "build": "abcdef1",
  "deployment": "helm"
}
```

| Field | Meaning |
|-------|---------|
| `instance_id` | Random 32-character hex id generated on the first ping and reused for the lifetime of the instance. Not derived from the URL, name, admin or any data. |
| `version` | Release version (`RYNI_VERSION`), or `dev` for local builds. |
| `build` | First 7 characters of the release commit (`RYNI_COMMIT`), or `unknown` when absent. |
| `deployment` | `helm`, `docker` or `bare` (from `RYNI_DEPLOYMENT`, else detected). |

No site names, tracking ids, URLs, hostnames, admin or user data, page views,
pings received from tracked applications or other analytics data are sent.
Rýni stores no IP addresses.

The ping is sent shortly after boot (at most once per 20 hours) and daily at
04:17 server local time (UTC in the container images). An instance is considered configured only after at least one site
or regular user exists; a fresh empty install does not ping. Failed pings are
logged and swallowed, never retried in a loop.

## Opting out

Any one of these disables telemetry:

- **Settings → Anonymous usage statistics** — superuser toggle. Rotating the
  instance id re-enables telemetry and registers the new id immediately.
- **Environment** — set `RYNI_TELEMETRY=0` (or `false`, `no`, `off`). This
  overrides the UI toggle.
- **Helm** — set `pocketbase.telemetry.enabled=false`; the chart renders
  `RYNI_TELEMETRY=0`.

The instance id is shown in **Settings → Anonymous usage statistics** so an
admin can identify their row in the receiving Rýni instance or ask for its
removal.

For forks, self-hosted statistics or tests, set `RYNI_TELEMETRY_ENDPOINT` to
another `/i/<slug>` URL. `RYNI_DEPLOYMENT` overrides the reported deployment
kind.
