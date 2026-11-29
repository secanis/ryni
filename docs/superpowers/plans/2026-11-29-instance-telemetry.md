# Instance telemetry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a Rýni site be `kind='instance'` so self-hosted applications can report hourly "still running, version X, N users" pings, with its own dashboard, without touching pageview stats.

**Architecture:** Shared `sites` record carries identity/ownership/members; telemetry rows go to a new `instance_pings` collection keyed `(site, instance_id, hour)`. Separate routes `POST /i/{slug}` (anonymous, shape-validated) and `GET /api/ryni/sites/{id}/instance-stats` (member-authenticated) so `records`, `ingest.js` aggregations and `stats.js` stay untouched.

**Tech Stack:** PocketBase JSVM hooks (goja, CommonJS libs), Vitest integration tests against a PocketBase container, SolidJS + Tailwind frontend, Vitest + jsdom.

**Spec:** `docs/superpowers/specs/2026-11-29-instance-telemetry-design.md`

## Global Constraints

- No credential on the ingest route. The public `endpoint_slug` is the only key; the design accepts forgery and relies on the hourly bucket + IP rate limit.
- `sites.kind` is `pageview` | `instance`; an unset/`''` value always reads as `pageview`.
- Built-in ping fields are exactly `instance_id`, `version`, `activeUsers`, `deployment`; everything else must be declared on the site (`sites.fields`, max 20, `key` matches `[a-z][a-z0-9_.-]{0,31}`, `type` ∈ `string|number|boolean`).
- One row per `(site, instance_id, hour)`, `hour` server-computed UTC `YYYY-MM-DDTHH`.
- Body cap 4 KB; `instance_id` matches `[A-Za-z0-9_.:-]{8,64}`; `activeUsers` integer clamped to `0…10_000_000`.
- Existing pageview behaviour and its test files must not change.
- Backend libs are `require()`d **inside** every handler (loader/executor VM split).

## Review Focus

- Ping with a missing or malformed `instance_id` must 400 and create no row — otherwise every retry spawns a new "instance".
- A declared field whose key collides with a built-in (`version`, `activeUsers`, …) must be rejected when saving the declaration, so it can never shadow a column in `extras`.
- A pageview site hitting `/i/{slug}` and an instance site hitting `/t/{slug}` must both 404 with no row written.
- Two pings from the same instance inside one hour must leave exactly one row carrying the later values.
- A viewer (not manager) may read `instance-stats`; a non-member must get 403.

---

### Task 1: Schema migration + rate-limit rule

**Files:**
- Create: `pocketbase/pb_migrations/1740000007_add_instance_telemetry.js`
- Test: `pocketbase/tests/collections.test.ts` (append assertions)

**Interfaces:**
- Produces: `sites.kind` (SelectField, values `pageview`/`instance`), `sites.fields` (JSONField), collection `instance_pings` with fields `created, updated, site, instance_id, hour, version, active_users, deployment, extras`; unique index `idx_instance_pings_site_instance_hour`; rate-limit rule labelled `POST /i/`.

- [ ] **Step 1: Write the failing assertions** in `pocketbase/tests/collections.test.ts`

```ts
it('adds instance telemetry schema', async () => {
  const admin = await createAdminClient();
  const sites = await admin.collections.getOne('sites');
  expect(sites.fields.map((f) => f.name)).toContain('kind');
  expect(sites.fields.map((f) => f.name)).toContain('fields');
  const pings = await admin.collections.getOne('instance_pings');
  expect(pings.fields.map((f) => f.name)).toEqual(
    expect.arrayContaining(['created', 'updated', 'site', 'instance_id', 'hour', 'version', 'active_users', 'deployment', 'extras']),
  );
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `cd pocketbase && npm test -- tests/collections.test.ts`
Expected: FAIL — `instance_pings` not found.

- [ ] **Step 3: Write the migration**

Follow `1740000005_add_privacy_settings.js` (idempotent field add + SQL backfill) and the `ensureCollection`/`addIndex` helpers in `1740000000_create_ryni_collections.js`:

- add `SelectField({ name:'kind', values:['pageview','instance'], maxSelect:1, required:false })` and `JSONField({ name:'fields', maxSize:20000 })` when missing;
- `UPDATE sites SET kind='pageview' WHERE kind='' OR kind IS NULL`;
- create `instance_pings`: `DateField created`, `AutodateField updated` (onCreate+onUpdate), `RelationField site` (cascadeDelete), `TextField instance_id` (required, max 64), `TextField hour` (required, max 20), `TextField version` (max 50), `NumberField active_users` (onlyInt), `TextField deployment` (max 30), `JSONField extras` (maxSize 20000); all four rules left null;
- raw-SQL unique index on `(site, instance_id, hour)` and plain index on `(site, hour)`;
- rate limits: if no rule with `label === 'POST /i/'`, append `{ label:'POST /i/', audience:'', duration:60, maxRequests:300 }` and save settings — do not change `enabled` or other rules.

- [ ] **Step 4: Re-run the test**

Run: `cd pocketbase && npm test -- tests/collections.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pocketbase/pb_migrations/1740000007_add_instance_telemetry.js pocketbase/tests/collections.test.ts
git commit -m "feat(telemetry): add instance ping schema and rate limit"
```

---

### Task 2: Shared site-access helper

**Files:**
- Modify: `pocketbase/pb_hooks/lib/access.js`
- Modify: `pocketbase/pb_hooks/lib/stats.js:47-58`

**Interfaces:**
- Produces: `access.authorizeSite(app, e, siteId)` → `{ role: 'superuser'|'manager'|'viewer' }` or `{ error: { status: number, message: string } }`. Used by Tasks 3 and 4.

- [ ] **Step 1: Write the helper** in `lib/access.js`

```js
// Request-level site authorisation shared by custom routes.
// Returns { role } on success, { error: { status, message } } otherwise.
function authorizeSite(app, e, siteId) { /* see rules below */ }
module.exports = { siteRole: siteRole, inRelation: inRelation, authorizeSite: authorizeSite };
```

Rules, copying the exact messages already used in `lib/stats.js`: no `e.auth` → 401 `unauthorized`; `e.auth` without `id` and no superuser → 401 `unrecognized token type`; superuser → `{ role:'superuser' }`; otherwise `siteRole(...)` — null → 403 `not a member of this site`; missing site record is not this helper's concern.

- [ ] **Step 2: Replace the inline block in `lib/stats.js`** (lines 48-58) with:

```js
var siteId = String(e.request.pathValue('siteId') || '').trim();
if (!siteId) return fail(e, 400, 'siteId is required');
var auth = access.authorizeSite($app, e, siteId);
if (auth.error) return fail(e, auth.error.status, auth.error.message);
```

- [ ] **Step 3: Run the existing stats tests**

Run: `cd pocketbase && npm test -- tests/stats.test.ts`
Expected: PASS — identical status codes and messages.

- [ ] **Step 4: Commit**

```bash
git add pocketbase/pb_hooks/lib/access.js pocketbase/pb_hooks/lib/stats.js
git commit -m "refactor(hooks): share site authorisation helper"
```

---

### Task 3: Instance ingest route

**Files:**
- Create: `pocketbase/pb_hooks/lib/ingest-instance.js`
- Create: `pocketbase/pb_hooks/ingest-instance.pb.js`
- Test: `pocketbase/tests/instance-ingest.test.ts`

**Interfaces:**
- Consumes: `require('${__hooks}/lib/http.js')` (`reply`, `replyError`, `toMs`, `getR`).
- Produces: `POST /i/{slug}` → 204 on success, 400 invalid payload, 404 unknown slug or non-instance site. `handler(e)` exported from `lib/ingest-instance.js`.

- [ ] **Step 1: Write the failing tests**

Use `pocketbase/tests/ingest.test.ts` as the template (`createAdminClient`, `fetch(getPbUrl() + '/i/' + slug)`). Create instance sites with a helper that sets `kind:'instance'` and optional `fields`.

```ts
it('creates one row per instance-hour and keeps the later values', async () => {
  const slug = await makeInstanceSite([]);
  expect((await post('/i/' + slug, { instance_id: 'inst-aaaaaaaa', version: '1.0.0', activeUsers: 3 })).status).toBe(204);
  expect((await post('/i/' + slug, { instance_id: 'inst-aaaaaaaa', version: '1.0.1', activeUsers: 5 })).status).toBe(204);
  const list = await admin.collection('instance_pings').getList(1, 10, { filter: `site="${id}"` });
  expect(list.totalItems).toBe(1);
  expect(list.items[0].version).toBe('1.0.1');
  expect(list.items[0].active_users).toBe(5);
});

it('rejects a malformed instance id and writes nothing', async () => {
  const slug = await makeInstanceSite([]);
  const res = await post('/i/' + slug, { instance_id: 'short' });
  expect(res.status).toBe(400);
  expect((await admin.collection('instance_pings').getList(1, 1)).totalItems).toBe(0);
});

it('404s cross-kind traffic', async () => {
  const pageview = await makeSite(['https://a.example']); // existing helper, kind omitted
  expect((await post('/i/' + pageview, { instance_id: 'inst-bbbbbbbb' })).status).toBe(404);
  const inst = await makeInstanceSite([]);
  expect((await fetch(`${getPbUrl()}/t/${inst}`, { method: 'POST', headers: { Origin: 'https://x.example' }, body: '{}' })).status).toBe(404);
});

it('drops undeclared and wrong-typed fields', async () => {
  const slug = await makeInstanceSite([{ key: 'build', type: 'string', label: 'Build' }, { key: 'storageGb', type: 'number', label: 'Storage' }]);
  await post('/i/' + slug, { instance_id: 'inst-cccccccc', build: 'abc123', storageGb: 'lots', secret: 'nope' });
  const rec = (await admin.collection('instance_pings').getList(1, 1)).items[0];
  expect(rec.extras).toEqual({ build: 'abc123' });
});
```

- [ ] **Step 2: Run and watch them fail**

Run: `cd pocketbase && npm test -- tests/instance-ingest.test.ts`
Expected: FAIL with 404 (route not registered).

- [ ] **Step 3: Implement `lib/ingest-instance.js`**

`handler(e)` order: slug lookup (`endpoint_slug` then `tracking_id`, like `ingest.js:138`) → 404 when absent or `kind !== 'instance'` (unset reads as `pageview`) → parse ≤4 KB JSON → validate `instance_id` (regex above; else 400) → build row.

`hour` = `new Date().toISOString().slice(0,13)`. `active_users` = `Math.max(0, Math.min(10000000, Math.floor(Number(body.activeUsers))))` when finite, else unset. `deployment`/`version` truncated with the same `str(v, max)` helper ingest.js uses. Extras: parse `site.fields` (JSONField arrives as a Go byte array — reuse the `bytesToUtf8` + `JSON.parse` pattern from `ingest.js:51-59`), keep only declared keys whose value matches the declared type (`string` ≤200 chars, finite `number`, `boolean`), drop the rest silently.

Upsert: `findFirstRecordByFilter('instance_pings', 'site={:s} && instance_id={:s} && hour={:s}', {...})`; if a record comes back, set the payload fields and `$app.save`. If it is `null`, create; wrap only the save in `try/catch`, and when the message contains `UNIQUE`, re-find the row once and save the payload onto it. Always answer 204 via `noContent(e)` (same empty-body rationale as `ingest.js:26-35`).

- [ ] **Step 4: Register the route**

`pb_hooks/ingest-instance.pb.js`, mirroring `ingest.pb.js`:

```js
routerAdd('POST', '/i/{slug}', (e) => {
  require(`${__hooks}/lib/ingest-instance.js`).handler(e);
});
```

- [ ] **Step 5: Re-run the tests**

Run: `cd pocketbase && npm test -- tests/instance-ingest.test.ts tests/ingest.test.ts`
Expected: PASS, and the pageview suite unchanged.

- [ ] **Step 6: Commit**

```bash
git add pocketbase/pb_hooks/lib/ingest-instance.js pocketbase/pb_hooks/ingest-instance.pb.js pocketbase/tests/instance-ingest.test.ts
git commit -m "feat(telemetry): add instance ping ingest"
```

---

### Task 4: Instance stats route

**Files:**
- Create: `pocketbase/pb_hooks/lib/instance-stats.js`
- Create: `pocketbase/pb_hooks/instance-stats.pb.js`
- Test: `pocketbase/tests/instance-stats.test.ts`

**Interfaces:**
- Consumes: `access.authorizeSite`, `http.reply/replyError/toMs/getR`.
- Produces: `GET /api/ryni/sites/{siteId}/instance-stats?from=<ISO>&to=<ISO>&window=<24|168|720>` returning `InstanceStats` (Task 5 types): `activeInstances`, `totalInstances`, `instances[]`, `versions[]`, `deployments[]`, `series[]`, `fields[]`.

- [ ] **Step 1: Write the failing tests**

Seed rows directly through the admin client with explicit `created`/`updated` values (DateField `created` is writable; `updated` is autodate — assert on it, do not set it). Cover: active vs total counts with a 24 h window versus a 30 d range; `versions` using each instance's latest row; viewer 200 / stranger 403; non-instance site 400.

```ts
expect(stats.activeInstances).toBe(1);
expect(stats.totalInstances).toBe(2);
expect(stats.versions).toEqual([{ value: '2.0.0', count: 1 }]);
```

- [ ] **Step 2: Run and watch them fail**

Run: `cd pocketbase && npm test -- tests/instance-stats.test.ts`
Expected: FAIL (404 route missing).

- [ ] **Step 3: Implement `lib/instance-stats.js`**

Order: siteId → `authorizeSite` → load site, reject when `kind !== 'instance'` with 400 `not an instance site` → parse `from`/`to` (defaults: 30 d ago → now) and `window` hours (default 24) → fold rows (`findRecordsByFilter('instance_pings', 'site={:s}', '-updated', 0, 0)`), keeping per-instance latest-by-`updated` and earliest `created`.

Return: `activeInstances` = latest rows with `updated >= now − window`; `totalInstances` = instances with any row `updated` in range; `instances` = `{instance_id, version, active_users, deployment, last_seen, first_seen, extras}`; `versions`/`deployments` = tallies over latest-per-instance; `series` = per UTC day (`instanceHours` = row count, `activeInstances` = distinct ids written that day); `fields` = per declared field, `{key, label, type, items}` where `number` yields `{value: day, count: latest value that day}` and `string|boolean` yield a `Breakdown` tally of the latest value per instance.

- [ ] **Step 4: Register the route** with `$apis.requireAuth()` exactly like `stats.pb.js`.

- [ ] **Step 5: Re-run the tests**

Run: `cd pocketbase && npm test -- tests/instance-stats.test.ts tests/stats.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add pocketbase/pb_hooks/lib/instance-stats.js pocketbase/pb_hooks/instance-stats.pb.js pocketbase/tests/instance-stats.test.ts
git commit -m "feat(telemetry): add instance stats route"
```

---

### Task 5: Frontend types, store and site card

**Files:**
- Modify: `frontend/src/types/index.ts`
- Modify: `frontend/src/stores/sites.ts`
- Modify: `frontend/src/components/sites/SiteCard.tsx`
- Test: `frontend/src/components/sites/SiteCard.test.tsx`

**Interfaces:**
- Produces: `type SiteKind = 'pageview' | 'instance'`; `interface InstanceField { key: string; type: 'string'|'number'|'boolean'; label: string }`; `Site` gains `kind?: SiteKind`, `fields?: InstanceField[]`; `InstanceStats`, `InstanceRow`, `InstancePoint`; `sitesStore.create` accepts `kind` and `fields`.

- [ ] **Step 1: Write the failing test** — an instance-kind site card renders the "telemetry" pill and never calls `/stats`:

```tsx
render(() => <SiteCard site={{ ...baseSite, kind: 'instance' }} />);
expect(screen.getByText('telemetry')).toBeInTheDocument();
expect(fetchSpy).not.toHaveBeenCalledWith(expect.stringContaining('/stats'), expect.anything());
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd frontend && npm test -- src/components/sites/SiteCard.test.tsx`

- [ ] **Step 3: Add types + store fields**

Types as in Interfaces. `sitesStore.create` payload gains `kind?: SiteKind` (default `'pageview'`) and `fields?: InstanceField[]`; `update` gains `fields?: InstanceField[]` (only sent when defined, same pattern as `labels`).

- [ ] **Step 4: Make `SiteCard` kind-aware**

`onMount`: if `props.site.kind === 'instance'` call `/api/ryni/sites/{id}/instance-stats` and render "instances" + "users" from the latest payload; otherwise unchanged. Render a neutral pill `telemetry` next to the tracking id for instance sites.

- [ ] **Step 5: Re-run the test**

Run: `cd frontend && npm test -- src/components/sites/SiteCard.test.tsx`

- [ ] **Step 6: Commit**

```bash
git add frontend/src/types/index.ts frontend/src/stores/sites.ts frontend/src/components/sites/SiteCard.tsx frontend/src/components/sites/SiteCard.test.tsx
git commit -m "feat(telemetry): type and surface instance sites"
```

---

### Task 6: Sites list sections and create flow

**Files:**
- Modify: `frontend/src/pages/Sites.tsx`
- Modify: `frontend/src/pages/SiteNew.tsx`
- Test: `frontend/src/pages/Sites.test.tsx` (create)

**Interfaces:**
- Consumes: `sitesStore`, `SiteCard`, `Snippet`.
- Produces: `/sites/new?kind=instance` creates a kind `instance` site and shows a curl snippet instead of `<script>`.

- [ ] **Step 1: Write the failing test** — with one pageview and one instance site in the store, two headings render in order `Sites`, `Instance telemetry`; the create page with `?kind=instance` hides "Allowed origins" and shows the curl block.

- [ ] **Step 2: Run it and see it fail**

Run: `cd frontend && npm test -- src/pages/Sites.test.tsx`

- [ ] **Step 3: Implement `Sites.tsx`**

Split `sitesStore.sites()` with `createMemo` into `pageview` (`kind !== 'instance'`) and `instance`. Render `<h1>Sites</h1>` + grid, then `<h2>Instance telemetry</h2>` + grid when the instance list is non-empty, with an "Add" button per section linking to `/sites/new` and `/sites/new?kind=instance`.

- [ ] **Step 4: Implement `SiteNew.tsx`**

Read `kind` from the router query (default `pageview`). Hide the origins field for `instance`; after create, render a curl snippet built inline (no new util needed):

```
curl -X POST <origin>/i/<slug> -H 'Content-Type: application/json' \
  -d '{"instance_id":"...","version":"1.0.0","activeUsers":0}'
```

- [ ] **Step 5: Re-run the test**

Run: `cd frontend && npm test -- src/pages/Sites.test.tsx`

- [ ] **Step 6: Commit**

```bash
git add frontend/src/pages/Sites.tsx frontend/src/pages/SiteNew.tsx frontend/src/pages/Sites.test.tsx
git commit -m "feat(telemetry): split sites list and add instance create flow"
```

---

### Task 7: Instance dashboard

**Files:**
- Modify: `frontend/src/components/charts/TimeSeries.tsx` (add optional `seriesLabel`)
- Modify: `frontend/src/pages/Dashboard.tsx`
- Create: `frontend/src/stores/instanceStats.ts`
- Create: `frontend/src/components/instances/InstanceTable.tsx`
- Test: `frontend/src/components/instances/InstanceTable.test.tsx`

**Interfaces:**
- Consumes: `instance-stats` payload, `StatCard`, `TimeSeries`, `Breakdown`.
- Produces: `instanceStatsStore.load(siteId, range, windowHours)`; `InstanceTable({ rows })` rendering instance id, version, users, last seen.

- [ ] **Step 1: Write the failing test** for `InstanceTable` — renders one row per instance and shows `—` for a missing version.

- [ ] **Step 2: Run it and see it fail**

Run: `cd frontend && npm test -- src/components/instances/InstanceTable.test.tsx`

- [ ] **Step 3: Implement store + table**, then extend `TimeSeries` with `seriesLabel?: string` (default `'views'`) used only in `aria-label` and the tooltip label.

- [ ] **Step 4: Branch `Dashboard.tsx` on kind**

Keep the pageview body byte-for-byte. For `kind === 'instance'`: stat cards `Running instances` (`activeInstances`), `Total instances` (`totalInstances`), plus one card per `versions` entry; series card titled `Running instances over time` fed `{date, views: activeInstances, uniqueVisitors: 0}` with `showUniques={false}`; `Breakdown` for versions, deployments and each declared field; `InstanceTable` last. Change the stats effect to `createEffect` on `[siteId(), site()?.kind]` and load only the matching store.

- [ ] **Step 5: Re-run the tests**

Run: `cd frontend && npm test -- src/components/instances src/pages`

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/charts/TimeSeries.tsx frontend/src/pages/Dashboard.tsx frontend/src/stores/instanceStats.ts frontend/src/components/instances frontend/src/pages
git commit -m "feat(telemetry): add instance dashboard"
```

---

### Task 8: Fields editor and telemetry snippet dialog

**Files:**
- Modify: `frontend/src/components/sites/SiteSettingsDialog.tsx`
- Modify: `frontend/src/components/sites/TrackingCodeDialog.tsx`
- Create: `frontend/src/utils/instanceFields.ts`
- Test: `frontend/src/utils/instanceFields.test.ts`, `frontend/src/components/sites/SiteDialogs.test.tsx`

**Interfaces:**
- Produces: `parseInstanceFields(input: string): InstanceField[]`, `INSTANCE_FIELD_KEY = /^[a-z][a-z0-9_.-]{0,31}$/`, `BUILT_IN_KEYS = ['instance_id','version','activeUsers','deployment']`.

- [ ] **Step 1: Write the failing tests** — `parseInstanceFields('build:string:Build, storageGb:number:Storage')` returns two typed fields; a key colliding with `version`, a bad key, and a 21st field are dropped; a missing label falls back to the key.

- [ ] **Step 2: Run it and see it fail**

Run: `cd frontend && npm test -- src/utils/instanceFields.test.ts`

- [ ] **Step 3: Implement `utils/instanceFields.ts`** (pure, same style as `utils/labels.ts`), then wire the settings dialog: for instance sites hide tracking mode, disclosure and origins, show a `Fields` textarea prefilled with `key:type:label` lines and save via `sitesStore.update(id, { fields })`. `TrackingCodeDialog` shows the curl block plus the declared keys for instance sites and keeps the JS snippet for pageview sites.

- [ ] **Step 4: Re-run the tests**

Run: `cd frontend && npm test -- src/utils/instanceFields.test.ts src/components/sites/SiteDialogs.test.tsx`

- [ ] **Step 5: Commit**

```bash
git add frontend/src/utils/instanceFields.ts frontend/src/utils/instanceFields.test.ts frontend/src/components/sites/SiteSettingsDialog.tsx frontend/src/components/sites/TrackingCodeDialog.tsx frontend/src/components/sites/SiteDialogs.test.tsx
git commit -m "feat(telemetry): declare instance fields and show telemetry snippet"
```

---

### Task 9: Docs page

**Files:**
- Create: `site/src/content/docs/docs/instance-telemetry.md`
- Modify: the docs sidebar/nav file if the site lists pages explicitly (check `site/src` alongside `tracking.md`)

**Interfaces:**
- Produces: a page documenting the ping, the payload, declared fields, and what is *not* collected.

- [ ] **Step 1: Write the page** — example curl, the four built-in fields, how to declare extra fields, the "anyone with the slug can post; counts are not authenticated" caveat, and the opt-out (stop pinging).
- [ ] **Step 2: Build the docs site**

Run: `cd site && npm run build`
Expected: success, page present in the output.

- [ ] **Step 3: Commit**

```bash
git add site/src/content/docs/docs/instance-telemetry.md
git commit -m "docs(telemetry): document instance pings"
```

---

### Task 10: Full verification

- [ ] **Step 1: Backend suite** — `cd pocketbase && npm test` → all green, pageview tests unchanged.
- [ ] **Step 2: Frontend suite + typecheck** — `cd frontend && npm test && npm run typecheck` → green.
- [ ] **Step 3: Production build** — `make build` → succeeds.
- [ ] **Step 4: Manual smoke** — `make up`, create an instance site, POST two pings in the same hour, confirm one row and a live dashboard.

## Self-Review Notes

- Spec sections covered: schema, ingest, stats, UI, backfill, tests, rollout docs. Pruning and the global "all instances" view are explicit non-goals in the spec's open questions and get no task.
- Token/rotation removed from the spec, so no task references it.
- `TimeSeries` reuse is a one-prop change, not a new chart — keeps the plan proportional.
