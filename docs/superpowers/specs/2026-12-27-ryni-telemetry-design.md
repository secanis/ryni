# RÝNI — anonymous instance telemetry design

Date: 2026-12-27

## Intent

RÝNI reports its own running installations to the RÝNI instance at
`https://stats.secanis.ch/i/nvwjqfjw`, mirroring STJÓRNA's opt-out telemetry.
One small daily ping lets the maintainer see how many RÝNI installations are
running and on which versions.

## Scope

- Payload: `instance_id` (random 32-hex, persisted), `version` (`RYNI_VERSION`,
  fallback `dev`), `build` (7-char `RYNI_COMMIT`, fallback `unknown`),
  `deployment` (`RYNI_DEPLOYMENT`, else `helm` in Kubernetes, else `bare`).
  No `activeUsers`, no custom declared fields, no site or user data.
- Trigger: backend PocketBase hooks only. Daily cron at 04:17 server time (UTC in container images) plus a
  minute boot cron guarded by a 20 h minimum interval. A configured instance
  pings shortly after boot; repeated restarts within 20 h do not. Failed
  attempts are throttled in memory and logged, never thrown.
- Configured gate: at least one `sites` row or one regular `users` row. An
  empty fresh install does not ping.
- Opt-out: `telemetry_disabled` bool on a new superuser-only
  `instance_settings` collection (absent/false = enabled), plus
  `RYNI_TELEMETRY=0|false|no|off` env kill switch that wins in every path.
- UI: superuser-only "Anonymous usage statistics" card on Settings with toggle,
  instance id + copy, last ping, rotate instance id (re-enables and sends a
  forced ping). No test-ping button.
- Manual route: `POST /api/ryni/telemetry/ping`, superuser auth, optional
  `{force}`; returns 200 `{ok, skipped?, statusCode?, error?}`.
- Deploy: Compose passes `RYNI_TELEMETRY` and `RYNI_DEPLOYMENT=docker`; Helm
  adds `pocketbase.telemetry.enabled` (default true) and
  `pocketbase.deployment` (default `helm`), rendering the env vars. The
  PocketBase image consumes `RYNI_COMMIT` as an env var alongside
  `RYNI_VERSION`.
- Docs: new telemetry page, configuration/README/Helm notes, PocketBase
  Docker Hub description. Tests and CI always run with `RYNI_TELEMETRY=0`;
  telemetry integration tests spawn throwaway PB containers against a local
  mock endpoint.

## Non-goals

- No retry queue, no telemetry dashboard inside RÝNI, no per-user analytics.
- No extra payload fields beyond the identity/build/deployment above.

## Constraints

- PocketBase v0.40 JSVM: `.pb.js` thin, logic in `pb_hooks/lib/*.js`
  required inside handlers/callbacks. `$http.send` throws on timeout/network
  and must be wrapped. Cron handlers run under `serve` only.
- Additive, idempotent migration later than `1796774400`.
- RÝNI's site `nvwjqfjw` accepts the built-in `version` and `deployment`
  fields. `build` is sent for parity with STJÓRNA; RÝNI drops it unless the
  site declares it.
