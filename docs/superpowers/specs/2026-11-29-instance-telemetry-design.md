# Instance telemetry — design

Date: 2026-11-29
Status: draft, awaiting approval

## Intent & why

Rýni tracks websites by page views. Self-hosted applications (STJÓRNA,
other services) want the same single place to report "I am running, this is
my version, this many people use me" — without pretending to be a browser.

Requested by Matthias: "allow two different tracking sites: one is the normal
one we have currently, a second one is a simpler tracking which accepts some
parameters (like version, activeUsers, xxx)." Explicitly *not* per-person
tracking: one ping per hour or day, counting running applications.

Today the only honest way to do this is to fake a page-view beacon from an
application backend (instance UUID as `visitor`, version in `page`), which
(a) is rejected by ingest unless the caller spoofs `Sec-Fetch-Site`, (b) mixes
rows that would silently corrupt `views`, `sessions` and `bounceRate`, and
(c) has no place to store `version` or `activeUsers`.

## Goals

1. A site can be of two kinds: `pageview` (today's behaviour) or `instance`
   (instance telemetry).
2. One small ingest route for `instance` sites accepting `instance_id`, `version`,
   `activeUsers`, optional `deployment` and whitelisted extras.
3. A dashboard for `instance` sites: running instances (active window), version
   mix, instances over time, per-instance last seen.
4. `instance` sites reuse the existing identity, ownership, members, share links,
   settings, backup and delete paths — no second permission model.
5. Pageview sites and their stats are untouched — same code path, same output.

## Non-goals

- No per-person tracking, no visitor IDs, no sessions, no heartbeats, no
  browser/OS/screen/language/UTM collection for `instance` sites.
- No Origin allowlist / CORS handling for `instance` ingest. It is a server-to-
  server POST addressed by the site slug; there is no credential.
- No free-form metric namespace. `version` and `activeUsers` are real columns;
  anything else goes into a key-whitelisted `extras` JSON object.
- No retention policy in this change (see Open questions: pruning).
- No mobile SDK, no agent, no auto-instrumentation. The application sends the
  ping itself (cron, startup hook, existing scheduler).

## Anti-goals

- An `instance` ping must never appear in `records` or affect a pageview site's
  numbers, and vice versa.
- No row-per-POST. Retries, restarts and double-sends must collapse.
- No unbounded cardinality from client-supplied keys.
- No silent behaviour change for existing sites: rows without `kind` behave
  exactly as today.

## Constraints

- PocketBase JSVM hooks. Each handler `require()`s its lib inside the handler
  (loader/executor VM split — see `pb_hooks/lib/http.js`).
- `sites` already carries identity: `tracking_id`, `endpoint_slug` (both
  unique), `allowed_origins`, `created_by`, `managers`, `viewers`, `labels`.
  Current shape comes from migrations 0000, 0002 (`created_by` → text), 0003
  (rate limits), 0005 (privacy fields), 0006 (`labels`); 0006 is the latest.
- Access rules live on the collection and in `pb_hooks/lib/access.js`
  (`siteRole`). Three handlers inline the same superuser-or-member check
  (`stats.js`, `members.js`, `export.js`).
- Rate limiting is PocketBase's built-in limiter: rules are a route **label**
  (prefix) plus an **audience** that is the client IP. There is no per-slug
  bucket, and the limiter already keys by IP for `POST /t/`.
- Frontend is SolidJS + Tailwind, routes in `frontend/src/App.tsx`; the site
  dashboard is one component reading one stats payload.
- Volume: ~24 rows per instance per day. Storage is negligible; correctness
  of counting matters more than query speed.

## Approaches considered

- **A — separate collection and separate ownership.** Cleanest data boundary,
  but duplicates the expensive part of `sites`: rules, `created_by`,
  `managers`/`viewers`, member resolution (`lib/members.js`), share dialog,
  settings dialog, cards. Two permission models to keep in sync forever.
- **B — same collection, same `records` collection, `sites.kind` only.** One
  schema change, but every read path must filter by kind. `stats.js` folds all
  rows for a site in one pass; a missing filter silently inflates `views`,
  `sessions`, `bounceRate` and the duration histogram. Two ingest contracts
  and two aggregations in the same files. Cheapest to start, most expensive to
  keep correct.
- **C (chosen) — shared identity, separate data.** `sites.kind` decides which
  pipeline a site belongs to; telemetry rows go to a new `instance_pings`
  collection, page views stay in `records`. Identity, ownership, members,
  share, settings and delete are inherited unchanged. Each pipeline has its
  own small lib, so no existing aggregation gains a branch.

## Decisions

### Schema

`sites`:

| field | type | notes |
|---|---|---|
| `kind` | SelectField `pageview` \| `instance` | no schema default exists; `''` is treated as `pageview` in code |
| `fields` | JSONField | declared dynamic fields for `instance` sites (see Declared fields); null/empty = built-ins only |

`instance_pings` (new collection, all API rules null — only hooks write it):

| field | type | notes |
|---|---|---|
| `created` | DateField | first ping of the bucket |
| `updated` | AutodateField | last write in the bucket |
| `site` | Relation → `sites`, cascade delete | |
| `instance_id` | TextField ≤ 64, required | application-generated random ID, stable across restarts and upgrades |
| `hour` | TextField (20) | `YYYY-MM-DDTHH`, server-computed, UTC |
| `version` | TextField ≤ 50 | |
| `active_users` | NumberField, onlyInt | ≥ 0, clamped |
| `deployment` | TextField ≤ 30 | e.g. `docker`, `helm`, `bare` |
| `last_seen` | DateField | stamped on every ping (not the autodate `updated`), so stats and tests can use a controllable timestamp |
| `extras` | JSONField | shape-validated keys only (see Ingest); no fixed key list |

Unique index on `(site, instance_id, hour)`. Index on `(site, hour)`.

Rationale for the bucket: one row per instance-hour caps the table at
24 rows/instance/day, makes node restarts and retries idempotent, and makes
"last seen" a plain max over `updated`. Aggregate to days at read time.

### Ingest

`POST /i/{slug}` — new route, separate file `pb_hooks/ingest-instance.pb.js`,
handler in `pb_hooks/lib/ingest-instance.js`.

- Look up the site by `endpoint_slug` (fallback `tracking_id`, same as
  `/t/{slug}`). 404 for unknown slug with no body, same anti-enumeration
  behaviour as today.
- Require `kind = 'instance'` (an unset `kind` reads as `pageview`); a pageview
  site answers 404 on this route (and an `instance` site answers 404 on
  `/t/{slug}`) so neither endpoint can be used against the other kind. This
  adds one guard to `lib/ingest.js`; its output for pageview sites is
  unchanged.
- **No credential.** Installers are unknown: anyone may self-host the app and
  ping, so a shared secret is not a trust boundary — it only gets pasted into
  public install docs. The `endpoint_slug` is the only key, exactly like the
  pageview ingest. Accepted risk: someone who knows the slug can post invented
  instances; the hour bucket keeps it idempotent and the IP rate limit caps
  volume. Parity with forged page views today.
- Body cap 4 KB, JSON. Reject non-JSON with 400.
- Validation: `instance_id` required (`[A-Za-z0-9_.:-]{8,64}`), `version`
  optional ≤ 50, `activeUsers` optional integer 0…1e7, `deployment` ≤ 30.
  Unknown top-level fields ignored.
- Dynamic fields are checked against the site's declared set (below). A key the
  installer sends but the site did not declare is dropped, not rejected — a
  telemetry ping should not fail because the app grew a field.
- Response `204`, no body. Errors: `400` invalid payload, `404` unknown slug or
  wrong kind.
- Upsert: try update-first (`findFirstRecordByFilter` returns `null` on miss —
  it does not throw), then insert; on a `UNIQUE constraint failed` from a
  concurrent first ping of the same instance-hour, re-fetch and update once.
  The loser of the race would otherwise lose its `version`/`active_users` for
  that hour, or 500 the client.
- Rate limiting: add a rule for `POST /i/` in a **new** migration
  (`1740000003` already ran on existing installs). It is IP-keyed like the
  existing `POST /t/` rule — the limiter has no per-slug bucket, and the
  "never store IPs" promise already does not hold for the limiter.

### Declared fields (the soft layer)

Because installers are unknown, trust has to come from *shape*, not from a
secret. Each `instance` site declares which extra keys it accepts:

```json
[
  { "key": "build",     "type": "string",  "label": "Build" },
  { "key": "storageGb", "type": "number",  "label": "Storage (GB)" },
  { "key": "haEnabled", "type": "boolean", "label": "HA enabled" }
]
```

- Max 20 declared fields. `key` matches `[a-z][a-z0-9_.-]{0,31}` and must not
  collide with built-ins (`instance_id`, `version`, `activeUsers`,
  `deployment`).
- `type` is one of `string` (≤ 200 chars) / `number` (finite) / `boolean`.
  A value of the wrong type is dropped, not coerced.
- Declared values are stored in `instance_pings.extras` keyed by `key`;
  unknown keys are dropped at ingest.
- Editing the declaration never rewrites history: existing rows keep whatever
  they stored, stats ignore undeclared keys.
- The declaration is the contract the app documents and the dashboard charts
  against — it is not a security control, and the design does not pretend it
  is.

### Stats

`GET /api/ryni/sites/{siteId}/instance-stats?from=<ISO>&to=<ISO>` — new route in
`pb_hooks/instance-stats.pb.js`, handler `lib/instance-stats.js`, guarded by
`$apis.requireAuth()` plus the same superuser-or-member check `stats.js` uses
(extract that check into `lib/access.js` as `requireSiteAccess(...)`; the same
block is duplicated in `stats.js`, `members.js` and `export.js`).

Payload:

- `activeInstances` — distinct `instance_id` with `last_seen` inside the active
  window (default 24 h, client-selectable 24 h / 7 d / 30 d).
- `totalInstances` — distinct `instance_id` with a ping (`last_seen`) inside the
  requested range.
- `instances` — per instance: `instance_id`, `version`, `active_users`,
  `deployment`, `last_seen`, `first_seen` (min `created`).
- `versions` — latest ping per instance in range, tallied by `version`.
- `series` — per day: `activeInstances`, `instanceHours` (rows). Raw POST count
  is not derivable by design — retries collapse into one row.
- `deployments` — tally of the latest ping per instance.
- `fields` — per declared field, a tally of the latest value per instance
  (numbers keep their numeric value, so `storageGb: 12` stays `12`).
- No summed "total users": two replicas of one deployment each reporting 100
  users would read 200. Per-instance `active_users` only.

No sessions, bounce, duration or visitor maths is computed here.

### UI

- `Sites.tsx`: two sections — **Sites** (kind `pageview`) on top, **Instance
  telemetry** (kind `instance`) below, same card grid. Empty section shows a
  one-line hint, not an empty grid.
- `SiteNew.tsx`: `kind` selector (Website / Application). For `instance` sites the
  origins field is hidden and the success step shows the curl snippet instead
  of `<script>`. Buttons on the Sites page pass `?kind=instance`.
- `Dashboard.tsx`: reads `site.kind` and renders one of two bodies —
  pageview body unchanged, telemetry body = stat cards (running instances, total
  instances, versions) + a time series of active instances + `Breakdown` for
  versions, deployments, and the instance table. The stats effect currently
  keys on `siteId` only; it must also key on `site()?.kind`, or the first
  render flashes pageview stats / calls the wrong endpoint.
- `TimeSeries` / `SeriesPoint` are pageview-shaped (`{date, views,
  uniqueVisitors}`). The telemetry body needs its own series type (or a
  generalized chart), not a direct reuse.
- `TrackingCodeDialog.tsx`: for `instance` sites show a copy-paste `curl` example
  (no token) plus the list of declared field names, not the JS snippet.
- `SiteSettingsDialog.tsx`: for `instance` sites hide tracking mode/disclosure/
  origins and show a **declared fields** editor (add/remove key, type, label;
  cap 20, validate the key format before save).
- New components under `frontend/src/components/instances/`; reuse `StatCard`,
  `Breakdown`, `Modal`, `CopyButton`.

### Backfill & compatibility

Migration `1740000007_add_instance_telemetry.js` (0006 is the latest):

- add `kind` (SelectField, no schema default) and `fields` (JSON);
- raw SQL `UPDATE sites SET kind='pageview' WHERE kind='' OR kind IS NULL`;
  code additionally treats `''` as `pageview`, because new rows created during
  rollout will have no `kind`;
- create `instance_pings` + indexes;
- add the `POST /i/` rate-limit rule (its own migration — editing 0003 does not
  run on existing installs);
- idempotent, same pattern as `1740000005_add_privacy_settings.js`.

No token is minted anywhere: nothing to create, rotate or leak.

## Tests

- `pocketbase/tests/instance-ingest.test.ts`: happy path creates exactly one row;
  second ping in the same hour updates it (no row growth); new hour inserts;
  `pageview` site on `/i/` 404; `instance` site on `/t/` 404; undeclared key
  dropped; wrong-typed declared value dropped; `activeUsers` clamping; body
  > 4 KB rejected; concurrent same-hour ping does not 500 and keeps the later
  values.
- `pocketbase/tests/instance-stats.test.ts`: active vs total instance counts across
  a controlled time range; version tally uses the latest ping per instance;
  member access enforced, non-member 403.
- Frontend: `SiteCard` badge for kind, `TrackingCodeDialog` curl variant,
  dashboard stat-card selection by kind (same style as `SiteDialogs.test.tsx`).
- Existing `ingest.test.ts` / `stats.test.ts` must pass unchanged — that is the
  regression proof for "pageview output untouched".

## Rollout

No feature flag: a site is `pageview` unless created as `instance`. Existing
databases get the new field defaulted, so behaviour is identical after the
migration. Docs: a new page under the existing docs site explaining the ping,
payload, declared fields and what is not collected.

## Open questions

1. **Scope of a declaration** — one field schema per telemetry site (an app has
   one shape), or per named event (`startup`, `usage`, …) with its own fields?
   One-per-site matches "how many apps are running" and keeps ingest tiny; per
   event is a different feature with its own page and is not in this design.
2. **Active window** — default 24 h, selectable 24 h / 7 d / 30 d. A container
   that stopped last night counts as inactive under 24 h. Confirm the default.
3. **Pruning** — `instance_pings` grows ~24 rows/instance/day. At 100 instances that
   is ~7 k rows/month; harmless for years, but a "delete pings older than N"
   job is cheap. Out of scope unless wanted.
4. **Per-site vs global view** — should there be an "all instances" summary
   page (running instances across every telemetry site), or is per-site enough?

## Resolved

- **Token: dropped** (option c from the review). Installers are unknown
  strangers, so a shared secret is theatre — it would be published in every
  install guide. Trust comes from shape (declared fields), the hour bucket and
  the IP rate limit. Accepted risk: anyone with the slug can post invented
  instances; keep the slug unguessable and treat it like the pageview id.
