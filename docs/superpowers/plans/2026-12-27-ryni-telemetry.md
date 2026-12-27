# RÝNI Instance Telemetry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Send one anonymous, opt-out daily instance ping from RÝNI to its RÝNI telemetry endpoint.

**Architecture:** A new `instance_settings` migration stores opt-out and identity state; `pb_hooks/telemetry.pb.js` registers daily/boot crons and a superuser route; `pb_hooks/lib/telemetry.js` owns the ping logic; a Settings card manages opt-out and ID rotation. Compose/Helm pass env vars and docs describe payload/opt-out.

**Tech Stack:** PocketBase v0.40 JSVM hooks, SolidJS frontend, Helm chart, Docker Compose, Astro Starlight docs.

**Spec:** `docs/superpowers/specs/2026-12-27-ryni-telemetry-design.md`

## Global Constraints

- Payload keys exactly `instance_id`, `version`, `build`, `deployment`; no `activeUsers` or extra fields.
- Default endpoint `https://stats.secanis.ch/i/nvwjqfjw`; override `RYNI_TELEMETRY_ENDPOINT`.
- Opt-out env `RYNI_TELEMETRY` in `0|false|no|off` wins everywhere.
- No test, CI, or e2e run may send a real ping; shared tests use `RYNI_TELEMETRY=0`.
- No ping before at least one `sites` or regular `users` row exists.
- Migration later than `1796774400`; idempotent.

## Review Focus

- Ping failure at boot must not delay/retry each minute or mark last_ping; covered by telemetry integration tests.
- Missing `RYNI_VERSION`/`RYNI_COMMIT`/`RYNI_DEPLOYMENT` fallback to `dev`/`unknown`/`bare`; covered by container C.
- Env kill switch and UI opt-out must block forced pings; covered by containers B and A.
- Non-superuser manual ping must be 403; covered by tenant-user-style test with regular user.
- Telemetry settings must load lazily without duplicate singleton rows; covered by first-ping test.

---

### Task 1: Backend telemetry schema, logic, route, tests

**Files:**
- Create: `pocketbase/pb_migrations/1797000000_add_instance_settings.js`
- Create: `pocketbase/pb_hooks/lib/telemetry.js`
- Create: `pocketbase/pb_hooks/telemetry.pb.js`
- Modify: `pocketbase/pb_hooks/lib/http.js` (add readBody/readJsonBody/nowStamp)
- Create: `pocketbase/tests/telemetry.test.ts`
- Modify: `pocketbase/setup.ts` (shared container `RYNI_TELEMETRY=0`)

- [x] Write failing integration test spawning three throwaway PB containers against a mock endpoint and asserting payload, reuse, failure, recent guard, opt-out, env kill, 403, not-configured, and fallbacks.
- [x] Run `npm test -- tests/telemetry.test.ts` and verify failure is missing migration/route.
- [x] Add migration, HTTP helpers, telemetry lib, telemetry hook, and shared test kill switch.
- [x] Run `npm test -- tests/telemetry.test.ts` and verify pass.
- [x] Run full `npm test` and commit.

### Task 2: Frontend Settings telemetry card

**Files:**
- Create: `frontend/src/components/settings/TelemetryPanel.tsx`
- Create: `frontend/src/components/settings/TelemetryPanel.test.tsx`
- Modify: `frontend/src/pages/Settings.tsx`

- [x] Write failing component test for toggle writing `telemetry_disabled`, ID display/copy, rotate calling `/api/ryni/telemetry/ping`.
- [x] Run `npm test -- src/components/settings/TelemetryPanel.test.tsx` and verify fail.
- [x] Implement panel and mount in Settings for superusers.
- [x] Run frontend full `npm run lint && npm run build && npm test` and commit.

### Task 3: Deployment wiring, docs, Helm checks

**Files:**
- Modify: `pocketbase/Dockerfile` (`ENV RYNI_COMMIT`)
- Modify: `docker-compose.yml`, `.env.example`
- Modify: `helm/ryni/values.yaml`, `helm/ryni/values.schema.json`, `helm/ryni/templates/pocketbase-deployment.yaml`, `helm/ryni/README.md`
- Modify: `scripts/test-helm.sh` (render checks for telemetry env)
- Modify: `README.md`, `site/astro.config.mjs`, `site/src/content/docs/docs/configuration.md`, `site/src/content/docs/docs/index.md`, `docker/pocketbase.md`
- Create: `site/src/content/docs/docs/telemetry.md`
- Modify: `scripts/test-helm.sh` maybe only lint checks; no real ping in kind test (default could ping stats! ensure helm test sets telemetry disabled? Actually kind test with default telemetry enabled would eventually ping after boot; test runs < 1 min maybe boot cron at next minute could send. Must set RYNI_TELEMETRY=0 in test-helm install or endpoint local; we should disable telemetry in test-helm via --set pocketbase.telemetry.enabled=false at install/upgrade or define env). Need inspect helm install invocation. Ensure test sets disabled.

- [x] Write doc/helm changes.
- [x] Run `make lint-helm`, `cd site && npm run build`, and shell check.
- [x] Commit.
