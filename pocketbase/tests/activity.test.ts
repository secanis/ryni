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

    const mine = await owner.pb
      .collection('audit_events')
      .getList(1, 50, { filter: `site = "${site.id}" && action = "site.updated"` });
    expect(mine.items.length).toBe(1);
    await expectRejected(stranger.pb.collection('audit_events').getOne(mine.items[0].id), 404);

    // Superusers bypass rules and see everything.
    const all = await admin.collection('audit_events').getList(1, 50);
    expect(all.items.some((e: any) => e.id === mine.items[0].id)).toBe(true);
  });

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

  it('records user changes and never leaks the password', async () => {
    const admin = await createAdminClient();
    const suffix = rand();
    const email = `audit-${suffix}@ryni.test`;
    const user = await admin.collection('users').create({
      email, password: 'secretpassword123', passwordConfirm: 'secretpassword123', name: 'Audit User',
    });

    const created = await siteEvents(admin, `action = "user.created" && target_id = "${user.id}"`);
    expect(created.items.length).toBe(1);
    expect(created.items[0]).toMatchObject({ source: 'dashboard', site: '', target_label: email });
    expect(JSON.stringify(created.items[0].changes)).not.toContain('secretpassword123');

    await admin.collection('users').update(user.id, { name: 'Renamed User' });
    const updated = await siteEvents(admin, `action = "user.updated" && target_id = "${user.id}"`);
    expect(updated.items[0].changes).toEqual([{ field: 'name', before: 'Audit User', after: 'Renamed User' }]);
    expect(JSON.stringify(updated.items)).not.toContain('secretpassword123');

    await admin.collection('users').update(user.id, {
      password: 'anotherpassword123', passwordConfirm: 'anotherpassword123',
    });
    const pw = await siteEvents(admin, `action = "user.password_changed" && target_id = "${user.id}"`);
    expect(pw.items.length).toBe(1);
    expect(JSON.stringify(pw.items[0].changes)).not.toContain('anotherpassword123');

    await admin.collection('users').delete(user.id);
    const deleted = await siteEvents(admin, `action = "user.deleted" && target_id = "${user.id}"`);
    expect(deleted.items.length).toBe(1);
    expect(deleted.items[0]).toMatchObject({ site: '', target_label: email });
  });

  it('truncates oversized diff values instead of dropping the event', async () => {
    const a = await createUserClient(`trunc-${rand()}`);
    const id = rand();
    const site = await a.pb.collection('sites').create({
      name: `Trunc ${id}`, tracking_id: id, endpoint_slug: id, allowed_origins: [], created_by: a.userId,
    });
    const bigLabels = Array.from({ length: 50 }, (_, i) => `label-${String(i).padStart(2, '0')}-${'x'.repeat(40)}`);
    expect(JSON.stringify(bigLabels).length).toBeGreaterThan(500);
    await a.pb.collection('sites').update(site.id, { labels: bigLabels });
    const events = await siteEvents(a.pb, `action = "site.updated" && target_id = "${site.id}"`);
    expect(events.items.length).toBe(1);
    const change = events.items[0].changes[0];
    expect(change.field).toBe('labels');
    expect(typeof change.after).toBe('string');
    expect(change.after.length).toBeLessThanOrEqual(500);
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
    // Hook-owned actions are never client-postable, even with a plausible body.
    await expectRejected(
      a.pb.send('/api/ryni/activity', {
        method: 'POST',
        body: { action: 'settings.updated', source: 'dashboard', target_id: 'oidc', changes: [] },
      }),
      400,
    );
  });

  it('fills site_label from the site when an MCP read posts only site', async () => {
    const a = await createUserClient(`mcp-label-${rand()}`);
    const id = rand();
    const site = await a.pb.collection('sites').create({
      name: `McpLabel ${id}`, tracking_id: id, endpoint_slug: id, allowed_origins: [], created_by: a.userId,
    });
    const res = await a.pb.send('/api/ryni/activity', {
      method: 'POST',
      body: { action: 'mcp.stats_visitors', source: 'mcp', site: site.id },
    });
    expect(res.id).toBeTruthy();
    const list = await siteEvents(a.pb, `action = "mcp.stats_visitors" && site = "${site.id}"`);
    const ev = list.items.find((x: any) => x.id === res.id);
    expect(ev).toBeTruthy();
    expect(ev.site).toBe(site.id);
    expect(ev.site_label).toBe(site.name);
    expect(ev.target_label).toBe('');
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

  it('records OIDC changes as key names without the secret', async () => {
    const admin = await createAdminClient();
    // The OIDC provider is global config on the `users` collection, so snapshot
    // it and restore afterwards — otherwise this test would leave a provider
    // behind and change what oidc.test.ts expects (no secret on first setup).
    const users = await admin.collections.getOne('users');
    const originalOauth2 = (users as any).oauth2;
    try {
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
    } finally {
      await admin.collections.update('users', { oauth2: originalOauth2 ?? {} });
    }
  });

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

  it('rejects the prune route for regular users', async () => {
    const a = await createUserClient(`prune-${rand()}`);
    await expectRejected(a.pb.send('/api/ryni/activity/prune', { method: 'POST' }), 403);
  });
});
