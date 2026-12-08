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

    const mine = await owner.pb.collection('audit_events').getList(1, 50, { filter: `site = "${site.id}"` });
    expect(mine.items.length).toBe(1);
    await expectRejected(stranger.pb.collection('audit_events').getOne(mine.items[0].id), 404);

    // Superusers bypass rules and see everything.
    const all = await admin.collection('audit_events').getList(1, 50);
    expect(all.items.some((e: any) => e.id === mine.items[0].id)).toBe(true);
  });
});
