# Activity & Audit Board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an `audit_events` collection and an Activity page that shows who changed what in Rýni — via the dashboard and the MCP server — with per-site visibility for users and full visibility for admins.

**Architecture:** PocketBase request hooks on `sites`/`users` write `audit_events` rows (covers dashboard and MCP writes). A small authenticated `POST /api/ryni/activity` route lets the MCP service and the frontend emit non-record events. Native collection rules handle visibility; superusers see all. The SolidJS frontend adds a read-only `/activity` page.

**Tech Stack:** PocketBase 0.40.6 (JS hooks + migrations), SolidJS + Vite + Tailwind, Node/TypeScript MCP service, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-09-activity-audit-board-design.md`

## Global Constraints

- Never store secrets: no `password`, `passwordConfirm`, `tokenKey`, `passwordHash`, OIDC `clientSecret`, SMTP credentials, or raw IPs in `changes`/`metadata`.
- `audit_events` is immutable through the API: `createRule`, `updateRule`, `deleteRule` = `null`; only hooks/routes write via `$app`.
- Audit writes must never fail the user's action: wrap every PB-side write in try/catch and log.
- Every event has `source` ∈ `dashboard` | `mcp` | `system`, and `actor_id`/`actor_label` derived from the request auth — never from the body.
- Retention: `RYNI_ACTIVITY_RETENTION_DAYS`, default `90`; daily cleanup.
- MCP headers: `X-Ryni-Source: mcp` and `X-Ryni-Tool: <tool>`.
- Action names: `site.created|site.updated|site.deleted`, `user.created|user.updated|user.deleted|user.password_changed`, `apikey.created|apikey.revoked`, `backup.created`, `settings.updated`, `mcp.<tool>`.
- PB integration tests build `localhost/ryni-pocketbase:test` **once**; rebuild it after changing hooks/migrations: `docker rmi localhost/ryni-pocketbase:test` before `npm test` (or `make test-pb`).
- Commit after every task.

## Review Focus

- An update that changes nothing must emit no event (no "changed nothing" rows).
- A password change must be traceable (`user.password_changed`) without the new value.
- A site deletion event has no `site` relation; only the actor and admins see it.
- A non-member must never list or view another site's events; a creator not in `managers` must.
- A failing audit write must not turn a successful site/user write into an error.

---

### Task 1: `audit_events` collection and rules

**Files:**
- Create: `pocketbase/pb_migrations/1796774400_add_audit_events.js`
- Test: `pocketbase/tests/activity.test.ts`

**Interfaces:**
- Produces: collection `audit_events` with fields `created`, `actor_id`, `actor_label`, `source`, `action`, `site` (relation → `sites`, cascadeDelete false), `site_label`, `target_id`, `target_label`, `changes` (json), `metadata` (json); indexes on `created`, `(site, created)`, `(actor_id, created)`.

- [ ] **Step 1: Write the failing test**

```ts
// pocketbase/tests/activity.test.ts
import { describe, it, expect } from 'vitest';
import { createAdminClient, createUserClient } from './helpers/client';

const rand = () => Math.random().toString(36).slice(2, 8);

function expectRejected(promise: Promise<unknown>, status: number): Promise<void> {
  return promise.then(
    () => { throw new Error(`expected ${status}, resolved`); },
    (err) => { expect(err?.status || err?.response?.status || err?.code).toBe(status); },
  );
}

describe('audit_events collection', () => {
  it('exists with the expected fields and is immutable for non-superusers', async () => {
    const admin = await createAdminClient();
    const col = await admin.collections.getOne('audit_events');
    const names = col.fields.map((f: any) => f.name);
    for (const f of ['created', 'actor_id', 'actor_label', 'source', 'action', 'site', 'site_label', 'target_id', 'target_label', 'changes', 'metadata']) {
      expect(names).toContain(f);
    }
    expect(col.createRule).toBeNull();
    expect(col.updateRule).toBeNull();
    expect(col.deleteRule).toBeNull();

    const a = await createUserClient(`immut-${rand()}`);
    await expectRejected(
      a.pb.collection('audit_events').create({ actor_id: a.userId, source: 'dashboard', action: 'site.created' }),
      403,
    );
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd pocketbase && docker rmi localhost/ryni-pocketbase:test >/dev/null 2>&1; npm test -- activity`
Expected: FAIL — collection `audit_events` not found.

- [ ] **Step 3: Write the migration**

Create `pocketbase/pb_migrations/1796774400_add_audit_events.js`. Follow the idempotent pattern of `1740000007_add_instance_telemetry.js`:

```js
migrate((app) => {
  let col;
  try { col = app.findCollectionByNameOrId('audit_events'); }
  catch (_) { col = new Collection({ name: 'audit_events', type: 'base', fields: [] }); app.save(col); col = app.findCollectionByNameOrId('audit_events'); }

  const add = (f) => { if (!col.fields.getByName(f.name)) col.fields.add(f); };
  add(new DateField({ name: 'created' }));
  add(new TextField({ name: 'actor_id', required: true, max: 100 }));
  add(new TextField({ name: 'actor_label', max: 200 }));
  add(new SelectField({ name: 'source', values: ['dashboard', 'mcp', 'system'], maxSelect: 1 }));
  add(new TextField({ name: 'action', required: true, max: 100 }));
  add(new RelationField({ name: 'site', collectionId: app.findCollectionByNameOrId('sites').id, maxSelect: 1, cascadeDelete: false }));
  add(new TextField({ name: 'site_label', max: 200 }));
  add(new TextField({ name: 'target_id', max: 100 }));
  add(new TextField({ name: 'target_label', max: 200 }));
  add(new JSONField({ name: 'changes', maxSize: 20000 }));
  add(new JSONField({ name: 'metadata', maxSize: 5000 }));
  app.save(col);

  const rule = "@request.auth.id != '' && (actor_id = @request.auth.id || (site != \"\" && (site.created_by = @request.auth.id || site.managers ~ @request.auth.id || site.viewers ~ @request.auth.id)))";
  col.listRule = rule;
  col.viewRule = rule;
  col.createRule = null;
  col.updateRule = null;
  col.deleteRule = null;
  app.save(col);

  const idx = (name, cols) => {
    const sql = `CREATE INDEX IF NOT EXISTS \`${name}\` ON \`audit_events\` (${cols});`;
    try { app.db().newQuery(sql).execute(); } catch (e) { console.log('[migration] index skipped:', e && e.message); }
  };
  idx('idx_audit_created', '`created`');
  idx('idx_audit_site_created', '`site`,`created`');
  idx('idx_audit_actor_created', '`actor_id`,`created`');
}, (app) => { /* keep data */ });
```

- [ ] **Step 4: Add the visibility test**

Append to `pocketbase/tests/activity.test.ts`:

```ts
it('shows site events to the creator, not to strangers', async () => {
  const owner = await createUserClient(`vis-owner-${rand()}`);
  const stranger = await createUserClient(`vis-stranger-${rand()}`);
  const id = rand();
  const site = await owner.pb.collection('sites').create({
    name: `Visible ${id}`, tracking_id: id, endpoint_slug: id, allowed_origins: [], created_by: owner.userId,
  });

  // No event exists yet at this task; insert one as the admin to test rules.
  const admin = await createAdminClient();
  await admin.collection('audit_events').create({
    action: 'site.updated', source: 'dashboard', actor_id: admin.authStore.model!.id,
    actor_label: 'admin@test.ryni.local', site: site.id, site_label: site.name,
    target_id: site.id, target_label: site.name, changes: [], metadata: {},
  });

  const mine = await owner.pb.collection('audit_events').getList(1, 50, { filter: `site = "${site.id}"` });
  expect(mine.items.length).toBe(1);
  await expectRejected(stranger.pb.collection('audit_events').getOne(mine.items[0].id), 404);

  // Superusers bypass rules and see everything.
  const all = await admin.collection('audit_events').getList(1, 50);
  expect(all.items.some((e: any) => e.id === mine.items[0].id)).toBe(true);
});
```

- [ ] **Step 5: Run the tests**

Run: `cd pocketbase && docker rmi localhost/ryni-pocketbase:test >/dev/null 2>&1; npx vitest run tests/activity.test.ts`
Expected: PASS. If the nested rule is rejected at save time, fall back to a denormalised `site_managers`/`site_viewers` snapshot and record the change in the design doc.

- [ ] **Step 6: Commit**

```bash
git add pocketbase/pb_migrations/1796774400_add_audit_events.js pocketbase/tests/activity.test.ts
git commit -m "feat(pb): add audit_events collection and visibility rules"
```

---

### Task 2: Activity helpers + site capture hooks

**Files:**
- Create: `pocketbase/pb_hooks/lib/activity.js`
- Create: `pocketbase/pb_hooks/activity.pb.js`
- Modify: `pocketbase/tests/activity.test.ts`

**Interfaces:**
- Produces: `writeEvent(app, event)`, `actor(event)`, `source(event)`, `diff(original, record, fields)`, `prune(app)` in `lib/activity.js`; site events written by `activity.pb.js`.

- [ ] **Step 1: Write the failing tests**

Append to `pocketbase/tests/activity.test.ts`:

```ts
async function siteEvents(pb: any, filter: string) {
  return pb.collection('audit_events').getList(1, 50, { filter, sort: '-created' });
}

it('records site create, update diff, delete, and MCP source', async () => {
  const a = await createUserClient(`cap-${rand()}`);
  const id = rand();
  const site = await a.pb.collection('sites').create({
    name: `Cap ${id}`, tracking_id: id, endpoint_slug: id, allowed_origins: [],
    tracking_mode: 'standard', created_by: a.userId,
  });

  const created = await siteEvents(a.pb, `action = "site.created" && target_id = "${site.id}"`);
  expect(created.items.length).toBe(1);
  expect(created.items[0]).toMatchObject({ actor_id: a.userId, source: 'dashboard', site: site.id, site_label: site.name });

  await a.pb.collection('sites').update(site.id, { tracking_mode: 'minimal' });
  const updated = await siteEvents(a.pb, `action = "site.updated" && target_id = "${site.id}"`);
  expect(updated.items.length).toBe(1);
  expect(updated.items[0].changes).toEqual([{ field: 'tracking_mode', before: 'standard', after: 'minimal' }]);

  await a.pb.send(`/api/collections/sites/records/${site.id}`, {
    method: 'PATCH', body: { name: `Renamed ${id}` },
    headers: { 'X-Ryni-Source': 'mcp', 'X-Ryni-Tool': 'sites_update' },
  });
  const viaMcp = await siteEvents(a.pb, `action = "site.updated" && target_id = "${site.id}"`);
  expect(viaMcp.items[0]).toMatchObject({ source: 'mcp' });
  expect(viaMcp.items[0].metadata.tool).toBe('sites_update');

  await a.pb.collection('sites').delete(site.id);
  const deleted = await siteEvents(a.pb, `action = "site.deleted"`);
  const row = deleted.items.find((e: any) => e.target_id === site.id);
  expect(row).toBeTruthy();
  expect(row.site).toBe('');
  expect(row.site_label).toBe(`Renamed ${id}`);
});

it('records no event for a no-op update', async () => {
  const a = await createUserClient(`noop-${rand()}`);
  const id = rand();
  const site = await a.pb.collection('sites').create({
    name: `Noop ${id}`, tracking_id: id, endpoint_slug: id, allowed_origins: [], created_by: a.userId,
  });
  await a.pb.collection('sites').update(site.id, { name: site.name });
  const events = await siteEvents(a.pb, `action = "site.updated" && target_id = "${site.id}"`);
  expect(events.items.length).toBe(0);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd pocketbase && docker rmi localhost/ryni-pocketbase:test >/dev/null 2>&1; npx vitest run tests/activity.test.ts`
Expected: FAIL — no events are written.

- [ ] **Step 3: Implement `lib/activity.js`**

```js
function getR(record, key) {
  try { return record ? record.get(key) : null; } catch (_) { return null; }
}
function text(value, max) {
  if (value == null) return '';
  var s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.length > max ? s.slice(0, max) : s;
}
function actor(e) {
  var id = getR(e.auth, 'id') || '';
  return { id: String(id), label: text(getR(e.auth, 'email') || getR(e.auth, 'name') || id, 200) };
}
function source(e) {
  try {
    return e.request && e.request.header.get('X-Ryni-Source') === 'mcp' ? 'mcp' : 'dashboard';
  } catch (_) { return 'dashboard'; }
}
function tool(e) {
  try { return e.request ? e.request.header.get('X-Ryni-Tool') || '' : ''; } catch (_) { return ''; }
}
function diff(original, record, fields) {
  var out = [];
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    var before = getR(original, f), after = getR(record, f);
    var bs = JSON.stringify(before), as = JSON.stringify(after);
    if (bs === as) continue;
    out.push({ field: f, before: JSON.parse(bs === undefined ? 'null' : bs), after: JSON.parse(as === undefined ? 'null' : as) });
  }
  return out;
}
function writeEvent(app, ev) {
  try {
    var col = app.findCollectionByNameOrId('audit_events');
    var rec = new Record(col);
    rec.set('created', ev.created || new Date().toISOString());
    rec.set('actor_id', ev.actor_id || '');
    rec.set('actor_label', text(ev.actor_label, 200));
    rec.set('source', ev.source || 'system');
    rec.set('action', ev.action);
    rec.set('site', ev.site || '');
    rec.set('site_label', text(ev.site_label, 200));
    rec.set('target_id', text(ev.target_id, 100));
    rec.set('target_label', text(ev.target_label, 200));
    rec.set('changes', ev.changes || []);
    rec.set('metadata', ev.metadata || {});
    app.save(rec);
    return rec;
  } catch (e) {
    console.log('[activity] write failed:', e && e.message ? e.message : e);
    return null;
  }
}
function retentionCutoff(nowMs, days) {
  return new Date(nowMs - days * 24 * 60 * 60 * 1000).toISOString();
}
function prune(app) {
  var days = parseInt($os.getenv('RYNI_ACTIVITY_RETENTION_DAYS') || '90', 10);
  if (!isFinite(days) || days < 1) days = 90;
  var cutoff = retentionCutoff(Date.now(), days);
  var deleted = 0;
  try {
    for (;;) {
      var rows = app.findRecordsByFilter('audit_events', 'created < {:cutoff}', '', 500, 0, { cutoff: cutoff }) || [];
      if (!rows.length) break;
      for (var i = 0; i < rows.length; i++) { app.delete(rows[i]); deleted++; }
      if (rows.length < 500) break;
    }
  } catch (e) { console.log('[activity] prune failed:', e && e.message); }
  return deleted;
}
module.exports = { actor: actor, source: source, tool: tool, diff: diff, writeEvent: writeEvent, retentionCutoff: retentionCutoff, prune: prune };
```

- [ ] **Step 4: Implement `activity.pb.js` for sites**

```js
const sites = 'sites';
const SITE_FIELDS = ['name', 'allowed_origins', 'tracking_mode', 'disclosure_mode', 'labels', 'fields', 'kind', 'managers', 'viewers', 'endpoint_slug', 'tracking_id'];

onRecordCreateRequest((e) => {
  e.next();
  const lib = require(`${__hooks}/lib/activity.js`);
  const a = lib.actor(e);
  lib.writeEvent(e.app, {
    actor_id: a.id, actor_label: a.label, source: lib.source(e), action: 'site.created',
    site: e.record.id, site_label: e.record.get('name'), target_id: e.record.id,
    target_label: e.record.get('name'), changes: [], metadata: { tool: lib.tool(e) || undefined },
  });
}, sites);

onRecordUpdateRequest((e) => {
  const lib = require(`${__hooks}/lib/activity.js`);
  const before = e.record.original();
  e.next();
  const changes = lib.diff(before, e.record, SITE_FIELDS);
  if (!changes.length) return;
  const a = lib.actor(e);
  lib.writeEvent(e.app, {
    actor_id: a.id, actor_label: a.label, source: lib.source(e), action: 'site.updated',
    site: e.record.id, site_label: e.record.get('name'), target_id: e.record.id,
    target_label: e.record.get('name'), changes: changes, metadata: { tool: lib.tool(e) || undefined },
  });
}, sites);

onRecordDeleteRequest((e) => {
  const lib = require(`${__hooks}/lib/activity.js`);
  const a = lib.actor(e);
  const snap = { id: e.record.id, name: e.record.get('name') };
  e.next();
  lib.writeEvent(e.app, {
    actor_id: a.id, actor_label: a.label, source: lib.source(e), action: 'site.deleted',
    site: '', site_label: snap.name, target_id: snap.id, target_label: snap.name, changes: [], metadata: {},
  });
}, sites);
```

- [ ] **Step 5: Run the tests**

Run: `cd pocketbase && docker rmi localhost/ryni-pocketbase:test >/dev/null 2>&1; npx vitest run tests/activity.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add pocketbase/pb_hooks/lib/activity.js pocketbase/pb_hooks/activity.pb.js pocketbase/tests/activity.test.ts
git commit -m "feat(pb): capture site activity with field diffs"
```

---

### Task 3: User capture hooks (incl. password change, redaction)

**Files:**
- Modify: `pocketbase/pb_hooks/activity.pb.js`
- Modify: `pocketbase/tests/activity.test.ts`

**Interfaces:**
- Produces: `user.created|user.updated|user.deleted|user.password_changed` events.

- [ ] **Step 1: Write the failing test**

```ts
it('records user changes and never leaks the password', async () => {
  const admin = await createAdminClient();
  const suffix = rand();
  const email = `audit-${suffix}@ryni.test`;
  const user = await admin.collection('users').create({
    email, password: 'secretpassword123', passwordConfirm: 'secretpassword123', name: 'Audit User',
  });

  const created = await siteEvents(admin, `action = "user.created" && target_id = "${user.id}"`);
  expect(created.items.length).toBe(1);
  expect(created.items[0]).toMatchObject({ source: 'dashboard' });
  expect(JSON.stringify(created.items[0].changes)).not.toContain('secretpassword123');

  await admin.collection('users').update(user.id, { name: 'Renamed User' });
  const updated = await siteEvents(admin, `action = "user.updated" && target_id = "${user.id}"`);
  expect(updated.items[0].changes).toEqual([{ field: 'name', before: 'Audit User', after: 'Renamed User' }]);

  await admin.collection('users').update(user.id, {
    password: 'anotherpassword123', passwordConfirm: 'anotherpassword123',
  });
  const pw = await siteEvents(admin, `action = "user.password_changed" && target_id = "${user.id}"`);
  expect(pw.items.length).toBe(1);
  expect(JSON.stringify(pw.items[0].changes)).not.toContain('anotherpassword123');
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd pocketbase && docker rmi localhost/ryni-pocketbase:test >/dev/null 2>&1; npx vitest run tests/activity.test.ts`
Expected: FAIL — no user events.

- [ ] **Step 3: Add the `users` hooks**

Append to `activity.pb.js`, using `const USER_FIELDS = ['email', 'name', 'verified'];` and the same create/update/delete shape. On update, before `e.next()`:

```js
let passwordChanged = false;
try { const body = e.requestInfo().body || {}; passwordChanged = !!body.password; } catch (_) {}
```

After `e.next()`, `const changes = lib.diff(before, e.record, USER_FIELDS);`
- if `changes.length` → `action: 'user.updated'`;
- else if `passwordChanged` → `action: 'user.password_changed'`, `changes: []`;
- else return.

Set `site: ''`, `target_label: e.record.get('email')`; delete hook captures `email` before `e.next()`.

- [ ] **Step 4: Run the tests**

Run: `cd pocketbase && docker rmi localhost/ryni-pocketbase:test >/dev/null 2>&1; npx vitest run tests/activity.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pocketbase/pb_hooks/activity.pb.js pocketbase/tests/activity.test.ts
git commit -m "feat(pb): capture user activity and password changes without secrets"
```

---

### Task 4: `POST /api/ryni/activity` route + retention endpoint

**Files:**
- Modify: `pocketbase/pb_hooks/lib/activity.js`
- Modify: `pocketbase/pb_hooks/activity.pb.js`
- Modify: `pocketbase/tests/activity.test.ts`

**Interfaces:**
- Produces: `POST /api/ryni/activity` (any authenticated user) → `{ id }`; `POST /api/ryni/activity/prune` (superuser) → `{ deleted }`. Body: `{ action, source?, site?, target_id?, target_label?, changes?, metadata? }`; actor always from `e.auth`.

- [ ] **Step 1: Write the failing tests**

```ts
it('accepts events from users, ignores spoofed actors, and enforces the allow-list', async () => {
  const a = await createUserClient(`route-${rand()}`);
  const res = await a.pb.send('/api/ryni/activity', {
    method: 'POST',
    body: { action: 'mcp.sites_list', source: 'mcp', actor_id: 'spoofed', metadata: { tool: 'sites_list' } },
  });
  expect(res.id).toBeTruthy();
  const list = await siteEvents(a.pb, `action = "mcp.sites_list"`);
  const ev = list.items.find((x: any) => x.id === res.id);
  expect(ev.actor_id).toBe(a.userId);
  expect(ev.source).toBe('mcp');

  await expectRejected(
    a.pb.send('/api/ryni/activity', { method: 'POST', body: { action: 'site.updated', source: 'dashboard' } }),
    400,
  );
});

it('rejects posting activity for a site the caller cannot access', async () => {
  const a = await createUserClient(`route-a-${rand()}`);
  const b = await createUserClient(`route-b-${rand()}`);
  const id = rand();
  const site = await a.pb.collection('sites').create({
    name: `Route ${id}`, tracking_id: id, endpoint_slug: id, allowed_origins: [], created_by: a.userId,
  });
  await expectRejected(
    b.pb.send('/api/ryni/activity', {
      method: 'POST', body: { action: 'mcp.stats_visitors', source: 'mcp', site: site.id },
    }),
    403,
  );
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd pocketbase && docker rmi localhost/ryni-pocketbase:test >/dev/null 2>&1; npx vitest run tests/activity.test.ts`
Expected: FAIL — 404 on the route.

- [ ] **Step 3: Implement the handlers and register the routes**

In `lib/activity.js` add `ACTIONS` (the Global Constraints list as an object/Set) and accept any `mcp.`-prefixed action in addition to it. Reject anything else with 400.

```js
function handler(e) {
  var http = require(`${__hooks}/lib/http.js`);
  var access = require(`${__hooks}/lib/access.js`);
  var body = {};
  try { body = JSON.parse(readerToString(e.request.body, 64 * 1024) || '{}') || {}; } catch (_) { body = {}; }
  var action = String(body.action || '');
  if (!action || (!ACTIONS[action] && action.indexOf('mcp.') !== 0)) return http.replyError(e, 400, 'unknown action');
  var src = body.source === 'mcp' || body.source === 'dashboard' ? body.source : 'dashboard';
  if (body.site) {
    var check = access.authorizeSite(e.app, e, String(body.site));
    if (check.error) return http.replyError(e, check.error.status, check.error.message);
  }
  var a = actor(e);
  var rec = writeEvent(e.app, {
    actor_id: a.id, actor_label: a.label, source: src, action: String(body.action),
    site: body.site ? String(body.site) : '', site_label: text(body.site_label, 200),
    target_id: text(body.target_id, 100), target_label: text(body.target_label, 200),
    changes: Array.isArray(body.changes) ? body.changes.slice(0, 50) : [],
    metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {},
  });
  if (!rec) return http.replyError(e, 500, 'failed to record activity');
  http.reply(e, 201, { id: rec.id });
}
function pruneHandler(e) {
  var http = require(`${__hooks}/lib/http.js`);
  http.reply(e, 200, { deleted: prune(e.app) });
}
module.exports.handler = handler;
module.exports.pruneHandler = pruneHandler;
```

In `activity.pb.js`:

```js
routerAdd('POST', '/api/ryni/activity', (e) => require(`${__hooks}/lib/activity.js`).handler(e), $apis.requireAuth());
routerAdd('POST', '/api/ryni/activity/prune', (e) => require(`${__hooks}/lib/activity.js`).pruneHandler(e), $apis.requireSuperuserAuth());
```

- [ ] **Step 4: Add the retention test**

```ts
it('prunes events older than the retention window via the superuser route', async () => {
  const admin = await createAdminClient();
  const old = await admin.collection('audit_events').create({
    created: '2000-01-01T00:00:00.000Z', action: 'site.updated', source: 'dashboard',
    actor_id: admin.authStore.model!.id, changes: [], metadata: {},
  });
  const res = await admin.send('/api/ryni/activity/prune', { method: 'POST' });
  expect(res.deleted).toBeGreaterThan(0);
  await expectRejected(admin.collection('audit_events').getOne(old.id), 404);
});
```

- [ ] **Step 5: Run the tests and commit**

Run: `cd pocketbase && docker rmi localhost/ryni-pocketbase:test >/dev/null 2>&1; npx vitest run tests/activity.test.ts`
Expected: PASS.

```bash
git add pocketbase/pb_hooks/lib/activity.js pocketbase/pb_hooks/activity.pb.js pocketbase/tests/activity.test.ts
git commit -m "feat(pb): authenticated activity route and retention pruning"
```

---

### Task 5: OIDC and PocketBase settings events

**Files:**
- Modify: `pocketbase/pb_hooks/lib/oidc.js`
- Modify: `pocketbase/pb_hooks/activity.pb.js`
- Modify: `pocketbase/tests/activity.test.ts`

**Interfaces:**
- Produces: `settings.updated` with `changes: [{ field, before, after }]` where values are `"set"`/`"changed"` booleans or key names — **never** `clientSecret`.

- [ ] **Step 1: Write the failing test**

```ts
it('records OIDC changes as key names without the secret', async () => {
  const admin = await createAdminClient();
  await admin.send('/api/ryni/oidc', {
    method: 'POST',
    body: {
      displayName: 'Test OIDC', clientId: 'client-1', clientSecret: 'super-secret-value',
      authUrl: 'https://idp.example/auth', tokenUrl: 'https://idp.example/token',
      userInfoUrl: 'https://idp.example/userinfo',
    },
  });
  const events = await siteEvents(admin, `action = "settings.updated"`);
  const ev = events.items.find((x: any) => x.metadata && x.metadata.kind === 'oidc');
  expect(ev).toBeTruthy();
  expect(JSON.stringify(ev.changes)).not.toContain('super-secret-value');
});
```

- [ ] **Step 2: Run to verify failure** — `cd pocketbase && npx vitest run tests/activity.test.ts` (rebuild image first). Expected: FAIL, no event.

- [ ] **Step 3: Emit from `lib/oidc.js`**

After the provider is saved in the POST handler, call:

```js
require(`${__hooks}/lib/activity.js`).writeEvent(e.app, {
  actor_id: String(e.auth.id || ''), actor_label: String(e.auth.get('email') || e.auth.id || ''),
  source: 'dashboard', action: 'settings.updated', site: '', target_id: 'oidc',
  target_label: 'OIDC', changes: [
    { field: 'displayName', before: '', after: 'set' },
    { field: 'clientId', before: '', after: 'set' },
    { field: 'clientSecret', before: '', after: 'changed' },
  ], metadata: { kind: 'oidc' },
});
```

The `before` values are placeholders only — do not read or store the previous values (one is the secret).

- [ ] **Step 4: Add the PB settings hook**

In `activity.pb.js` (wrap the body in try/catch so a settings save can never fail):

```js
onSettingsUpdateRequest((e) => {
  try {
    var lib = require(`${__hooks}/lib/activity.js`);
    e.next();
    if (JSON.stringify(e.oldSettings) === JSON.stringify(e.newSettings)) return;
    lib.writeEvent(e.app, {
      actor_id: String(e.auth.id || ''), actor_label: String(e.auth.get('email') || ''),
      source: 'dashboard', action: 'settings.updated', site: '', target_id: 'pocketbase',
      target_label: 'PocketBase settings',
      changes: [{ field: 'settings', before: 'changed', after: 'changed' }],
      metadata: { kind: 'settings' },
    });
  } catch (err) {
    console.log('[activity] settings event skipped:', err && err.message ? err.message : err);
  }
});
```

This hook is best-effort: the dashboard never touches PB settings (OIDC is on the `users` collection), so it only covers raw API/admin changes and stores no values.

- [ ] **Step 5: Run the tests and commit** — PASS, then:

```bash
git add pocketbase/pb_hooks/lib/oidc.js pocketbase/pb_hooks/activity.pb.js pocketbase/tests/activity.test.ts
git commit -m "feat(pb): record OIDC and settings changes as key names only"
```

---

### Task 6: Retention cron

**Files:**
- Modify: `pocketbase/pb_hooks/activity.pb.js`

**Interfaces:**
- Consumes: `prune(app)` from Task 2/4.
- Produces: daily `cronAdd('activity-retention', '0 3 * * *', ...)`.

- [ ] **Step 1: Register the cron**

```js
cronAdd('activity-retention', '0 3 * * *', () => {
  require(`${__hooks}/lib/activity.js`).prune($app);
});
```

- [ ] **Step 2: Verify boot does not error**

Run: `cd pocketbase && docker rmi localhost/ryni-pocketbase:test >/dev/null 2>&1; npx vitest run tests/activity.test.ts`
Expected: PASS (the whole file; a bad cron expression aborts PB startup and every test fails).

- [ ] **Step 3: Commit**

```bash
git add pocketbase/pb_hooks/activity.pb.js
git commit -m "feat(pb): prune activity events daily"
```

---

### Task 7: MCP source header and tool tag

**Files:**
- Modify: `mcp/src/pb.ts`
- Modify: `mcp/src/tools.ts`
- Test: `mcp/test/activity.test.ts`

**Interfaces:**
- Produces: every MCP → PB API request carries `X-Ryni-Source: mcp`; write tools add `X-Ryni-Tool: <tool>`.

- [ ] **Step 1: Write the failing test**

```ts
// mcp/test/activity.test.ts
import { describe, it, expect, vi } from 'vitest';
import { PbClient } from '../src/pb';

it('tags PocketBase API requests as MCP', async () => {
  const fetchMock = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
  const pb = new PbClient('http://pb.test');
  await pb.request('pb-token', '/api/collections/sites/records');
  const headers = new Headers((fetchMock.mock.calls[0] as any)[1].headers);
  expect(headers.get('X-Ryni-Source')).toBe('mcp');
});
```

- [ ] **Step 2: Run it to verify it fails** — `cd mcp && npx vitest run test/activity.test.ts`. Expected: FAIL (header missing).

- [ ] **Step 3: Add the default header**

In `PbClient.request`, add `'X-Ryni-Source': 'mcp'` to the merged headers (after `Authorization`). Leave `authRequest` unchanged (auth calls are not collection activity).

- [ ] **Step 4: Add the tool header at write call sites**

In `mcp/src/tools.ts`, for `sites_create`, `sites_update`, `sites_delete` (the non-dry-run DELETE call), pass:

```ts
headers: { 'X-Ryni-Tool': 'sites_create' /* or the tool name */ },
```

- [ ] **Step 5: Run the tests and commit**

Run: `cd mcp && npx vitest run test/activity.test.ts`
Expected: PASS.

```bash
git add mcp/src/pb.ts mcp/src/tools.ts mcp/test/activity.test.ts
git commit -m "feat(mcp): tag PocketBase requests with activity source and tool"
```

---

### Task 8: MCP read-tool events

**Files:**
- Modify: `mcp/src/tools.ts`
- Modify: `mcp/test/activity.test.ts`

**Interfaces:**
- Produces: `READ_TOOLS` set and `postReadEvent(pb, userId, tool, args, siteId?)` (exported for tests); `run()` posts after a successful read tool.

- [ ] **Step 1: Write the failing test**

```ts
import { postReadEvent, READ_TOOLS } from '../src/tools';

it('lists exactly the read-only tools', () => {
  expect([...READ_TOOLS].sort()).toEqual([
    'sites_get', 'sites_list', 'stats_live', 'stats_visitors',
    'telemetry_instance', 'telemetry_instances', 'telemetry_stats',
  ]);
});

it('posts a read event with the site when the tool is site-scoped', async () => {
  const request = vi.fn(async () => ({ id: 'evt1' }));
  await postReadEvent({ request } as any, 'user1', 'stats_visitors', { site_id: 'abcdefghij12345' });
  expect(request).toHaveBeenCalledWith('user1', '/api/ryni/activity', expect.objectContaining({
    method: 'POST',
    body: expect.stringContaining('"action":"mcp.stats_visitors"'),
  }));
  const body = JSON.parse((request.mock.calls[0] as any)[2].body);
  expect(body.site).toBe('abcdefghij12345');
  expect(body.source).toBe('mcp');
});
```

- [ ] **Step 2: Run to verify failure** — `cd mcp && npx vitest run test/activity.test.ts`. Expected: FAIL (exports missing).

- [ ] **Step 3: Implement**

```ts
export const READ_TOOLS = new Set([
  'sites_list', 'sites_get', 'stats_visitors', 'stats_live',
  'telemetry_stats', 'telemetry_instances', 'telemetry_instance',
]);

export async function postReadEvent(
  pb: Pick<PbSession, 'request'>,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
  siteId?: string,
): Promise<void> {
  const site = siteId && SITE_ID.test(siteId) ? siteId : '';
  await pb.request(userId, '/api/ryni/activity', {
    method: 'POST',
    body: JSON.stringify({
      action: `mcp.${tool}`, source: 'mcp', site,
      target_id: site, target_label: '', changes: [],
      metadata: { tool },
    }),
  });
}
```

In `run()`, after `fn(ctx)` succeeds and before returning:

```ts
if (READ_TOOLS.has(tool)) {
  const siteId = typeof args?.site_id === 'string' ? args.site_id : undefined;
  try { await postReadEvent(deps.pb, ctx.userId, tool, args as Record<string, unknown>, siteId); }
  catch { /* never break the tool */ }
}
```

- [ ] **Step 4: Teach the test fetch mock about the new endpoint**

In `mcp/test/app.test.ts`'s `mockFetch`, add before the final `throw`:

```ts
if (url.includes('/api/ryni/activity')) return Response.json({ id: 'evt1' });
```

- [ ] **Step 5: Run the tests and commit**

Run: `cd mcp && npx vitest run test/activity.test.ts test/app.test.ts`
Expected: PASS.

```bash
git add mcp/src/tools.ts mcp/test/activity.test.ts
git commit -m "feat(mcp): record read-tool usage in the activity feed"
```

---

### Task 9: MCP API-key events

**Files:**
- Modify: `mcp/src/app.ts`
- Modify: `mcp/test/app.test.ts`

**Interfaces:**
- Produces: `apikey.created` / `apikey.revoked` with `source: 'dashboard'`, `target_label` = key name (create) or key id (revoke).

- [ ] **Step 1: Write the failing test**

In `mcp/test/app.test.ts`, extend `mockFetch` to capture `/api/ryni/activity` calls (same handler as Task 8), then:

```ts
it('records API-key create and revoke as dashboard activity', async () => {
  const created = await request(built.app)
    .post('/oauth/keys')
    .set('Authorization', `Bearer ${PB_TOKEN}`)
    .send({ name: 'Laptop', scopes: ['mcp:read'] });
  expect(created.status).toBe(201);

  const calls = (globalThis.fetch as any).mock.calls.map((c: any[]) => String(c[0]));
  expect(calls.some((u: string) => u.endsWith('/api/ryni/activity'))).toBe(true);

  (globalThis.fetch as any).mockClear();
  await request(built.app)
    .delete(`/oauth/keys/${created.body.apiKey.id}`)
    .set('Authorization', `Bearer ${PB_TOKEN}`);
  const after = (globalThis.fetch as any).mock.calls
    .filter((c: any[]) => String(c[0]).endsWith('/api/ryni/activity'))
    .map((c: any[]) => JSON.parse(c[1].body));
  expect(after.some((b: any) => b.action === 'apikey.revoked')).toBe(true);
});
```

- [ ] **Step 2: Run to verify failure** — `cd mcp && npx vitest run test/app.test.ts`. Expected: FAIL (no activity POST).

- [ ] **Step 3: Emit after create/revoke**

Define a small helper in `app.ts` (or a new `mcp/src/activity.ts`):

```ts
async function recordActivity(pbSession: PbSession, userId: string, payload: Record<string, unknown>) {
  try {
    await pbSession.request(userId, '/api/ryni/activity', {
      method: 'POST', body: JSON.stringify({ source: 'dashboard', site: '', changes: [], ...payload }),
    });
  } catch { /* never fail the key operation */ }
}
```

Call after `apiKeys.create(...)` with `{ action: 'apikey.created', target_id: created.record.id, target_label: created.record.name }`, and after a successful revoke with `{ action: 'apikey.revoked', target_id: id, target_label: id }`.

- [ ] **Step 4: Run the tests and commit**

Run: `cd mcp && npx vitest run test/app.test.ts test/activity.test.ts`
Expected: PASS.

```bash
git add mcp/src/app.ts mcp/test/app.test.ts
git commit -m "feat(mcp): record API-key create and revoke activity"
```

---

### Task 10: Frontend type and service

**Files:**
- Modify: `frontend/src/types/index.ts`
- Create: `frontend/src/services/activity.ts`
- Test: `frontend/src/services/activity.test.ts`

**Interfaces:**
- Produces: `AuditEvent` type; `listEvents(params)` and `postActivityEvent(input)`.

```ts
export interface AuditChange { field: string; before: unknown; after: unknown }
export interface AuditEvent {
  id: string; created: string; actor_id: string; actor_label: string;
  source: 'dashboard' | 'mcp' | 'system'; action: string;
  site: string; site_label: string; target_id: string; target_label: string;
  changes: AuditChange[]; metadata: Record<string, unknown>;
}
```

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect, vi } from 'vitest';
const getList = vi.fn(async () => ({ items: [], totalItems: 0, page: 1, perPage: 50, totalPages: 0 }));
vi.mock('~/services/pocketbase', () => ({ pb: { collection: () => ({ getList }) } }));
import { listEvents } from './activity';

it('sorts newest first, paginates and filters by site and source', async () => {
  await listEvents({ page: 2, site: 'site1', source: 'mcp' });
  expect(getList).toHaveBeenCalledWith(2, 50, expect.objectContaining({
    sort: '-created',
    filter: expect.stringContaining('site = "site1"'),
  }));
});
```

- [ ] **Step 2: Run to verify failure** — `cd frontend && npx vitest run src/services/activity.test.ts`. Expected: FAIL (module missing).

- [ ] **Step 3: Implement**

```ts
export async function listEvents(params: { page?: number; site?: string; source?: string; action?: string; actor?: string }) {
  const parts = ['1=1'];
  if (params.site) parts.push(`site = "${params.site}"`);
  if (params.source) parts.push(`source = "${params.source}"`);
  if (params.actor) parts.push(`actor_id = "${params.actor}"`);
  if (params.action) parts.push(`action ~ "${params.action}"`);
  return pb.collection('audit_events').getList(params.page ?? 1, 50, { sort: '-created', filter: parts.join(' && ') });
}

export async function postActivityEvent(input: { action: string; source: 'dashboard' | 'mcp'; site?: string; target_id?: string; target_label?: string }) {
  return pb.send('/api/ryni/activity', { method: 'POST', body: input });
}
```

- [ ] **Step 4: Run the test and commit**

Run: `cd frontend && npx vitest run src/services/activity.test.ts`
Expected: PASS.

```bash
git add frontend/src/types/index.ts frontend/src/services/activity.ts frontend/src/services/activity.test.ts
git commit -m "feat(frontend): activity service and types"
```

---

### Task 11: Activity page, route and nav

**Files:**
- Create: `frontend/src/utils/relativeTime.ts`
- Create: `frontend/src/utils/relativeTime.test.ts`
- Create: `frontend/src/components/activity/ActivityRow.tsx`
- Create: `frontend/src/pages/Activity.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/components/layout/Shell.tsx`
- Test: `frontend/src/pages/Activity.test.tsx`

**Interfaces:**
- Produces: `/activity` route; row shows actor, action, target, source badge, relative time; expandable diff.

- [ ] **Step 1: Write the failing tests**

```ts
// relativeTime.test.ts
import { expect, it } from 'vitest';
import { relativeTime } from './relativeTime';
it('formats recent and older times', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  expect(relativeTime('2026-12-09T11:59:40Z', now)).toBe('just now');
  expect(relativeTime('2026-12-09T11:57:00Z', now)).toBe('3 min ago');
  expect(relativeTime('2026-12-08T12:00:00Z', now)).toBe('1 d ago');
});
```

```tsx
// Activity.test.tsx
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'solid-js/web';

const state = vi.hoisted(() => ({ superuser: false, events: [] as any[] }));

vi.mock('~/services/activity', () => ({
  listEvents: vi.fn(async () => ({ items: state.events, totalItems: state.events.length })),
  postActivityEvent: vi.fn(),
}));
vi.mock('~/stores/sites', () => ({
  sitesStore: { load: vi.fn(), sites: () => [], loading: () => false },
}));
vi.mock('~/stores/auth', () => ({
  auth: { isSuperuser: () => state.superuser, isAuthenticated: () => true },
}));

import Activity from './Activity';

const event = {
  id: 'e1', created: '2026-12-09T11:57:00Z', actor_id: 'u1', actor_label: 'matthias@example.com',
  source: 'mcp', action: 'site.updated', site: 's1', site_label: 'ryni.ch',
  target_id: 's1', target_label: 'ryni.ch',
  changes: [{ field: 'tracking_mode', before: 'standard', after: 'minimal' }], metadata: { tool: 'sites_update' },
};

afterEach(() => { document.body.innerHTML = ''; state.events = []; state.superuser = false; });

describe('Activity page', () => {
  it('renders MCP changes with actor, target and source', async () => {
    state.events = [event];
    const host = document.createElement('div');
    document.body.appendChild(host);
    render(() => <Activity />, host);
    await vi.waitFor(() => { expect(host.textContent).toContain('matthias@example.com'); });
    expect(host.textContent).toContain('ryni.ch');
    expect(host.textContent).toContain('MCP');
  });

  it('shows the empty state and hides the actor filter for non-admins', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    render(() => <Activity />, host);
    await vi.waitFor(() => { expect(host.textContent).toContain('No activity yet'); });
    expect(host.textContent).not.toContain('Actor');
  });

  it('shows the actor filter for admins', async () => {
    state.superuser = true;
    const host = document.createElement('div');
    document.body.appendChild(host);
    render(() => <Activity />, host);
    await vi.waitFor(() => { expect(host.textContent).toContain('Actor'); });
  });
});
```

- [ ] **Step 2: Run to verify failure** — `cd frontend && npx vitest run src/pages/Activity.test.tsx src/utils/relativeTime.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement**

`relativeTime(iso, nowMs = Date.now())`: `<60s` → "just now"; `<60m` → `N min ago`; `<24h` → `N h ago`; else `N d ago`.

`Activity.tsx`: on mount call `listEvents({})`; `createSignal` for page/site/source/actions; filters reuse the sites store for the site dropdown; admin actor filter only when `auth.isSuperuser()`; render rows with `For`, an empty state, and a refresh button. Use the existing Tailwind tokens/classes (`text-muted`, `border-border`, `bg-accent`, `rounded-radius-sm`). `ActivityRow` expands to show `changes` as `field: before → after`.

Register in `App.tsx` inside `RequireAuth`: `<Route path="/activity" component={Activity} />`, and in `Shell.tsx`:

```tsx
<A href="/activity" class="hover:underline">Activity</A>
```

- [ ] **Step 4: Run the tests and build**

Run: `cd frontend && npx vitest run src/pages/Activity.test.tsx src/utils/relativeTime.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/utils/relativeTime.ts frontend/src/utils/relativeTime.test.ts frontend/src/components/activity/ActivityRow.tsx frontend/src/pages/Activity.tsx frontend/src/pages/Activity.test.tsx frontend/src/App.tsx frontend/src/components/layout/Shell.tsx
git commit -m "feat(frontend): activity page with filters and diffs"
```

---

### Task 12: Backup emission

**Files:**
- Modify: `frontend/src/components/settings/BackupPanel.tsx`
- Modify: `frontend/src/components/settings/BackupPanel.test.tsx`

- [ ] **Step 1: Write the failing test**

Mock `~/services/activity` with `postActivityEvent: vi.fn()`; click "Create backup" (the existing test helper drives the same create path) and assert:

```ts
expect(postActivityEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'backup.created', source: 'dashboard' }));
```

- [ ] **Step 2: Run to verify failure** — `cd frontend && npx vitest run src/components/settings/BackupPanel.test.tsx`. Expected: FAIL.

- [ ] **Step 3: Implement**

In `BackupPanel.create()`, after `await createBackup(backupName())`:

```ts
void postActivityEvent({ action: 'backup.created', source: 'dashboard', target_label: backupName() });
```

(Compute the name once into a variable and reuse it for both calls.)

- [ ] **Step 4: Run the test and commit**

Run: `cd frontend && npx vitest run src/components/settings/BackupPanel.test.tsx`
Expected: PASS.

```bash
git add frontend/src/components/settings/BackupPanel.tsx frontend/src/components/settings/BackupPanel.test.tsx
git commit -m "feat(frontend): record backup creation in the activity feed"
```

---

### Task 13: Env, Helm, docs

**Files:**
- Modify: `.env.example`
- Modify: `helm/ryni/values.yaml`
- Modify: `helm/ryni/values.schema.json`
- Modify: `helm/ryni/templates/pocketbase-deployment.yaml`
- Modify: `site/src/content/docs/docs/configuration.md`
- Modify: `site/src/content/docs/docs/mcp.md`
- Modify: `README.md`

- [ ] **Step 1: Add the env var**

`.env.example`:

```
# Activity/audit event retention in days. Default 90.
RYNI_ACTIVITY_RETENTION_DAYS=90
```

- [ ] **Step 2: Helm**

Add `pocketbase.activityRetentionDays: 90` to `values.yaml` with a comment, mirror it in `values.schema.json` (`"activityRetentionDays": { "type": "integer", "minimum": 1, "default": 90 }`), and in `pocketbase-deployment.yaml`:

```yaml
- name: RYNI_ACTIVITY_RETENTION_DAYS
  value: {{ .Values.pocketbase.activityRetentionDays | default 90 | toString | quote }}
```

- [ ] **Step 3: Docs**

Add `RYNI_ACTIVITY_RETENTION_DAYS` to the configuration table; add a short "Activity" section to `mcp.md` explaining that MCP reads/writes appear on the Activity page, that events never contain secrets, and the retention default. Add "Activity & audit trail" to the README feature list.

- [ ] **Step 4: Verify**

Run: `cd site && npm run build`
Run: `./scripts/test-helm.sh --lint-only`
Expected: both pass.

- [ ] **Step 5: Commit**

```bash
git add .env.example helm/ryni/values.yaml helm/ryni/values.schema.json helm/ryni/templates/pocketbase-deployment.yaml site/src/content/docs/docs/configuration.md site/src/content/docs/docs/mcp.md README.md
git commit -m "docs: document activity retention and MCP audit trail"
```

---

## Final verification

- [ ] `cd pocketbase && docker rmi localhost/ryni-pocketbase:test >/dev/null 2>&1; npm test`
- [ ] `cd mcp && npm run build && npm test`
- [ ] `cd frontend && npm run lint && npm run typecheck && npm test`
- [ ] `cd site && npm run build`
- [ ] `./scripts/test-helm.sh --lint-only`
- [ ] Manual smoke: edit a site via MCP with a real key, confirm the `/activity` row shows the actor, `MCP` badge, and the changed field.
