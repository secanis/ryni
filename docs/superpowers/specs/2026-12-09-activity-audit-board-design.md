# Rýni — Activity & Audit Board — Design

Date: 2026-12-09
Status: draft (awaiting approval)
Owner: Matthias

## Intent & why

Rýni now has two ways for a user to act on an instance:

1. the web dashboard (create/edit/delete sites, members, labels, users,
   API keys, OIDC settings, backups), and
2. the **MCP server** (`sites_create`, `sites_update`, `sites_delete` and
   read tools such as `stats_visitors`), reachable by an API key from an
   external AI client.

Today neither entry point leaves a user-facing trace. The MCP container
keeps a low-level `audit_log` in its own sqlite database (tool name, args,
status, duration), but it is invisible in the UI and says nothing about
what actually changed. The only accountability is the mutable
`created_by`/`updated` fields on `sites`.

We want an **Activity board**: one page that answers "who did what, when,
and what changed", covering both the dashboard and MCP, so the new MCP
feature is visible and accountable.

## Goals

- A single **Activity** page showing recent events, newest first, with
  field-level detail for updates ("matthias changed `tracking_mode` on
  *ryni.ch* from standard to minimal · via MCP · 2 min ago").
- Every user sees their **own actions** and activity on **sites they can
  access** (creator / manager / viewer).
- **Superusers (global admins) see everything.**
- Cover **write actions** from both the dashboard and MCP, plus **MCP
  read-tool usage** (so MCP adoption is visible), plus the non-record
  actions: API-key create/revoke, backup create, OIDC/settings changes.
- Events are **immutable** and **retained** (configurable, default 90
  days), so the trail cannot be edited through the API.
- No secrets, passwords, tokens, or raw IPs are ever stored in an event.

## Non-goals

- Reconstructing history that predates this feature (no backfill; the
  board starts empty).
- Logging every dashboard **read** (page views of the UI, stats queries) —
  too noisy, low value.
- Per-field diffing of `pb_data` at the database level, or full row
  snapshots of large records.
- Real-time push in v1 (page loads/refreshes on demand; PB realtime is a
  later polish).
- Replacing the MCP `audit_log`; it stays as low-level tool diagnostics
  (args, duration, request id) for MCP operators.

## Anti-goals (what would make this a failure even if it works)

- Leaking one user's or one site's activity to an unauthorised user.
- Storing secrets (API keys, passwords, OIDC client secret, SMTP password)
  inside an event's `changes`/`metadata`.
- Making writes slower or able to fail because audit logging failed — the
  event write must never break the user's action.
- Duplicating every MCP write twice (once as a tool call, once as a
  change).

## Constraints

- Stack is fixed: SolidJS + PocketBase (v0.40.6) + JS hooks/migrations;
  MCP is a separate Node/TypeScript service talking to PocketBase over its
  HTTP API.
- The ingest path (`records`, `instance_pings`) is anonymous and hot; it is
  **not** instrumented by this feature.
- PocketBase request hooks (`onRecord*Request`) fire for the built-in
  collection API, which **both** the dashboard SDK and the MCP server use.
  That is the capture seam.
- Superusers bypass collection rules, which gives admins "see all" for
  free.

## Approaches

1. **A — PocketBase-native `audit_events` collection (chosen).**
   Record request hooks on `sites` and `users` capture changes from both
   entry points; explicit emissions cover API keys, backups and settings;
   MCP read-tool calls post through a small authenticated route. Native
   collection rules handle visibility; superusers see all.
   *Trade-off:* several capture points, but one source of truth, native
   permissions, real before/after diffs.
2. **B — MCP sqlite `audit_log` as the source.**
   Extend the existing table and have the UI read it through the MCP
   service. *Trade-off:* hard dependency on MCP being up, permissions
   re-implemented in code, two stores. Rejected.
3. **C — Surface only MCP `audit_log`, MCP-only, minimal.**
   Fast, but partial: no dashboard changes and no real "what changed".
   Rejected as the chosen path; kept as a fallback.

## The how, as decided

### Data model — `audit_events` collection

Base collection, created by a new migration
(`pocketbase/pb_migrations/<ts>_add_audit_events.js`), idempotent like the
existing migrations.

| field | type | notes |
|---|---|---|
| `created` | DateField | set by the writer; sort key |
| `actor_id` | TextField, required, max 100 | user id **or** superuser id |
| `actor_label` | TextField, max 200 | email (fallback name) snapshot at write time |
| `source` | SelectField `dashboard` \| `mcp` \| `system` | one |
| `action` | TextField, required, max 100 | e.g. `site.updated`, `mcp.stats_visitors` |
| `site` | RelationField → `sites`, max 1, `cascadeDelete: false` | nullable; drives visibility |
| `site_label` | TextField, max 200 | site-name snapshot; survives site deletion |
| `target_id` | TextField, max 100 | site/user/key id |
| `target_label` | TextField, max 200 | site name / user email / key name |
| `changes` | JSONField, maxSize 20000 | `[{field, before, after}]`, redacted |
| `metadata` | JSONField, maxSize 5000 | e.g. `{tool, duration_ms}`, never secrets |

Indexes: `created`, `(site, created)`, `(actor_id, created)`.

`actor_id` is a plain string, not a relation, for the same reason
`created_by` is: the actor may be a superuser (`_superusers`) or a
`users` record.

### Capture points

**1. Record request hooks — `sites`, `users`** (covers dashboard **and**
MCP, because MCP uses the collection API with the user's token):

- `onRecordCreateRequest` → after `e.next()`, write `site.created` /
  `user.created`.
- `onRecordUpdateRequest` → snapshot `e.record.original()` before
  `e.next()`, write `site.updated` / `user.updated` with a field diff
  after `e.next()`. If the diff is empty **and** no password flag is
  present, write nothing. A password change (no diffable field) writes
  `user.password_changed` with no values, so it stays traceable without
  leaking anything.
- `onRecordDeleteRequest` → snapshot the record before `e.next()`, write
  `site.deleted` / `user.deleted` after. The delete event's `site` is empty
  (the referenced row no longer exists; a relation would fail validation),
  so it is visible to the actor and admins only — see visibility note.

Source is read from the `X-Ryni-Source` request header the MCP sets
(`mcp`), defaulting to `dashboard`. The MCP also sends `X-Ryni-Tool` so
the change event can carry `metadata.tool` (e.g. `sites_update`).

Diff fields:

- `sites`: `name`, `allowed_origins`, `tracking_mode`, `disclosure_mode`,
  `labels`, `fields`, `kind`, `managers`, `viewers`, `endpoint_slug`,
  `tracking_id`.
- `users`: `email`, `name`, `verified`. Never `password`, `tokenKey`,
  `passwordHash`.
- `_superusers`: out of scope for v1 (superuser creation isn't a normal
  user action).

Values are truncated (e.g. 500 chars per side) and secrets are
allow-list-excluded.

**2. Explicit emissions:**

- **API keys** (`apikey.created`, `apikey.revoked`) exist only in the MCP
  sqlite store, so the MCP service posts them after success. They are
  minted/revoked from the dashboard `ApiKeysPanel`, so `source` is
  `dashboard` (source means *the entry point the human used*, not which
  service wrote the row).
- **Backups** (`backup.created`) — the frontend `BackupPanel` posts after a
  successful create; scheduled/system backups are not logged in v1.
- **OIDC / settings** (`settings.updated`) — the dashboard OIDC form calls
  the custom `POST /api/ryni/oidc` route, which saves the provider on the
  **`users` collection**, not PocketBase settings. So `onSettingsUpdateRequest`
  does not cover it. Instead, `lib/oidc.js` writes the event itself after a
  successful save, storing **changed key names only** (never values;
  never `clientSecret`). The hook is kept out of this path.
- A `onSettingsUpdateRequest` handler is still registered for operators who
  change PocketBase settings through the raw API/admin UI. It writes a
  single `settings` change marker and never reads or stores any setting
  values (some contain secrets). It is best-effort and wrapped so it can
  never fail the settings save.

**3. MCP read-tool usage** (`mcp.<tool>`):

A small `run()` change in `mcp/src/tools.ts` posts an event for the
read-only tools (`sites_list`, `sites_get`, `stats_visitors`,
`stats_live`, `telemetry_stats`, `telemetry_instances`,
`telemetry_instance`), with `source: "mcp"` and
`metadata: { tool, duration_ms }`. When the tool takes a single
`site_id` (everything except `sites_list`), the event carries that
**site**, so the site's managers/viewers see MCP usage on their site; the
route still enforces the `lib/access.js` check. `sites_list` spans sites
and stays actor/admin-only. Write tools do not post here: their `site.*`
event already comes from the PB hook, which avoids duplicates.

### Writing events

- PB-side writers use `$app.save()` (bypasses rules), wrapped in
  try/catch; a failure is logged and **never** propagated.
- MCP-side/backup writers POST to a new authenticated route
  `POST /api/ryni/activity` (`$apis.requireAuth()`). The route:
  - derives `actor_id`/`actor_label` from `e.auth` (body actor ignored,
    so nobody can impersonate another user);
  - accepts an action from a fixed allow-list;
  - accepts `source` only `mcp` or `dashboard`;
  - when `site` is provided, verifies the caller is a creator/manager/
    viewer of it via `lib/access.js` (prevents spamming another site's
    board);
  - writes via `$app` and returns the created event id.
- The collection's `createRule` stays `null`; only the route and hooks
  write. The MCP keeps its sqlite `audit_log` untouched.

### Visibility rules (collection API)

```
listRule / viewRule:
  @request.auth.id != '' &&
  (
    actor_id = @request.auth.id ||
    (site != "" && (
      site.created_by = @request.auth.id ||
      site.managers ~ @request.auth.id ||
      site.viewers ~ @request.auth.id
    ))
  )
createRule: null
updateRule: null   // immutable
deleteRule: null   // retention cron runs via $app
```

This mirrors the existing `sites` rules exactly, including `created_by`
(a creator who was never added to `managers` still sees their site's feed,
matching `lib/access.js#siteRole`). Superusers bypass rules → see all.

**Visibility is derived from *current* membership.** Consequences, all
accepted and to be tested as expected behaviour:

- adding a viewer/manager retrospectively exposes the site's past events
  to them (they can already read the site's full stats history, so this is
  not a new leak);
- removing a member hides the site's events from them;
- `site.deleted` events have no `site` relation and are visible to the
  actor and admins only;
- `sites_list` MCP events span multiple sites, so they carry no `site` and
  are actor/admin-only too.

No membership snapshot is stored on events in v1.

### Retention

A daily PocketBase cron job deletes events older than
`RYNI_ACTIVITY_RETENTION_DAYS` (default `90`, matching the MCP default),
via `$app.delete` in batches. Documented in `.env.example` and the Helm
chart. No UI for retention in v1.

### UI

- New route `/activity` (`frontend/src/pages/Activity.tsx`), nav item
  "Activity" in `Shell.tsx` for every authenticated user.
- Layout, newest first, PB list API (`sort=-created`, `perPage=50`,
  pagination).
- Filters: **site** (the caller's sites; admins: all), **source**
  (dashboard/mcp/system), **action family** (site / user / api key /
  backup / settings / MCP usage). Admins additionally get an **actor**
  filter.
- Each row: actor label, action phrase, target, changed-field chips,
  source badge, relative time (absolute on hover). Update rows expand to
  a before/after diff table.
- Empty state: "No activity yet. Changes made here or via MCP will appear
  here."
- Read-only; no mutation affordances. Refresh button (realtime later).
- New `frontend/src/services/activity.ts` (list + POST for the backup
  event), `AuditEvent` type in `types/index.ts`, small presentational
  components under `components/activity/`.

### MCP integration details

- `mcp/src/pb.ts`: add `X-Ryni-Source: mcp` to every **collection/route**
  request (not to auth login/refresh).
- Write tools pass `X-Ryni-Tool: <tool>` so the PB hook can enrich the
  change event.
- `run()` posts read-tool events to `POST /api/ryni/activity`.
- API-key routes post `apikey.created` / `apikey.revoked` events with
  `source: "dashboard"` (the human used the dashboard, even though the MCP
  service persists the key).

### Docs

- `.env.example` + Helm `values.yaml`/schema + configuration docs for
  `RYNI_ACTIVITY_RETENTION_DAYS`.
- `site/src/content/docs/docs/` — add Activity to the MCP/features
  documentation (the same feature lists PR #46 touches), and note the
  audit posture (no secrets, retention).
- `README.md` feature list.

## Testing

- **PocketBase integration tests:**
  - site create/update/delete → exactly one event, correct actor, source,
    target, and field-level diff;
  - `X-Ryni-Source: mcp` → `source=mcp` and `metadata.tool` captured;
  - user create/update/delete → event, and no password/token fields leak;
  - visibility: actor sees own; member sees site events; non-member gets
    none; superuser sees all;
  - immutable: direct create/update/delete through the collection API is
    rejected (rules null);
  - `/api/ryni/activity`: unauthenticated rejected; actor cannot be
    spoofed; site access enforced; action allow-list enforced;
  - OIDC save writes `settings.updated` with changed **key names** only
    (no `clientSecret`);
  - password change writes `user.password_changed` with no values; a no-op
    update writes nothing;
  - retention cron deletes only old rows.
- **MCP tests:** header set on PB requests; read tool posts exactly one
  event; write tool does not post `mcp.*` (only the PB-side `site.*`);
  API-key create/revoke posts with `source: dashboard`.
- **Frontend tests:** page renders rows and diff, filters, empty state,
  relative time; admin sees actor filter; non-admin doesn't.
- **E2E:** out of scope for this iteration — the repo has no Playwright
  setup, and adding one (MCP-in-the-loop harness + CI job) is its own
  project. Cover the same ground with the PB/MCP/frontend test suites.

## What's left to the builder

- Exact migration timestamp/name and collection field options (min/max,
  hidden flags for `actor_id`?).
- Exact diff redaction list and truncation sizes.
- Cron expression (e.g. `0 3 * * *`) and batch size for retention.
- Whether to denormalise a `visible_to` relation if PB rejects the nested
  `site.managers` traversal in rules (integration test decides).
- Relative-time helper and diff-table styling consistent with the design
  language spec.
- Whether the Activity page uses PB realtime for live updates in a later
  iteration.
