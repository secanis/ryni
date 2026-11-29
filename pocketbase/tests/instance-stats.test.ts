import { describe, it, expect, beforeAll } from 'vitest';
import { createAdminClient, createUserClient } from './helpers/client';

const DAY = 24 * 3600 * 1000;
const rand = () => Math.random().toString(36).slice(2, 8);

let admin: Awaited<ReturnType<typeof createAdminClient>>;

beforeAll(async () => {
  admin = await createAdminClient();
});

async function makeSite(kind: string | null, fields?: unknown[], userId?: string) {
  const slug = rand();
  const site = await admin.collection('sites').create({
    name: 'Stats Site',
    tracking_id: slug,
    endpoint_slug: slug,
    allowed_origins: [],
    ...(kind ? { kind } : {}),
    ...(fields ? { fields } : {}),
    ...(userId ? { created_by: userId } : { created_by: admin.authStore.model?.id }),
  });
  return site.id;
}

async function seed(
  siteId: string,
  row: {
    instance_id: string;
    version?: string;
    last_seen: string;
    created: string;
    active_users?: number;
    deployment?: string;
    extras?: Record<string, unknown>;
  },
) {
  const hour = row.last_seen.slice(0, 13);
  return admin.collection('instance_pings').create({ site: siteId, hour, ...row });
}

function range(days: number) {
  return {
    from: new Date(Date.now() - days * DAY).toISOString(),
    to: new Date(Date.now() + DAY).toISOString(),
  };
}

async function stats(siteId: string, query: Record<string, string | number>) {
  return admin.send(`/api/ryni/sites/${siteId}/instance-stats`, { query });
}

describe('instance stats route', () => {
  it('separates the active window from the requested range', async () => {
    const siteId = await makeSite('instance');
    await seed(siteId, {
      instance_id: 'inst-recent-1',
      version: '2.0.0',
      active_users: 4,
      last_seen: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      created: new Date(Date.now() - 5 * DAY).toISOString(),
    });
    await seed(siteId, {
      instance_id: 'inst-stale-22',
      version: '1.0.0',
      active_users: 9,
      last_seen: new Date(Date.now() - 3 * DAY).toISOString(),
      created: new Date(Date.now() - 5 * DAY).toISOString(),
    });

    const res = await stats(siteId, { ...range(30), window: 24 });
    expect(res.activeInstances).toBe(1);
    expect(res.totalInstances).toBe(2);
    expect(res.instances).toHaveLength(2);
    expect(res.instances[0]).toMatchObject({ version: expect.any(String), active_users: expect.any(Number) });
  });

  it('reports first_seen as the earliest bucket for the instance', async () => {
    const siteId = await makeSite('instance');
    const early = new Date(Date.now() - 10 * DAY).toISOString();
    await seed(siteId, {
      instance_id: 'inst-first-01',
      version: '1.0.0',
      last_seen: new Date(Date.now() - 9 * DAY).toISOString(),
      created: early,
    });
    await seed(siteId, {
      instance_id: 'inst-first-01',
      version: '2.0.0',
      last_seen: new Date(Date.now() - 1 * DAY).toISOString(),
      created: new Date(Date.now() - 9 * DAY).toISOString(),
    });

    const res = await stats(siteId, { ...range(30), window: 24 });
    expect(res.instances).toHaveLength(1);
    expect(res.instances[0].version).toBe('2.0.0');
    expect(Date.parse(res.instances[0].first_seen)).toBeLessThanOrEqual(Date.parse(early) + 1000);
  });

  it('tallies versions and deployments from the latest ping per instance', async () => {
    const siteId = await makeSite('instance');
    await seed(siteId, {
      instance_id: 'inst-version-1',
      version: '1.0.0',
      deployment: 'docker',
      last_seen: new Date(Date.now() - 2 * DAY).toISOString(),
      created: new Date(Date.now() - 3 * DAY).toISOString(),
    });
    await seed(siteId, {
      instance_id: 'inst-version-1',
      version: '3.0.0',
      deployment: 'docker',
      last_seen: new Date(Date.now() - 1 * DAY).toISOString(),
      created: new Date(Date.now() - 3 * DAY).toISOString(),
    });

    const res = await stats(siteId, { ...range(7), window: 24 });
    expect(res.versions).toEqual([{ value: '3.0.0', count: 1 }]);
    expect(res.deployments).toEqual([{ value: 'docker', count: 1 }]);
  });

  it('reports declared fields as a tally of the latest value per instance', async () => {
    const siteId = await makeSite('instance', [
      { key: 'build', type: 'string', label: 'Build' },
      { key: 'storageGb', type: 'number', label: 'Storage (GB)' },
    ]);
    await seed(siteId, {
      instance_id: 'inst-field-01',
      version: '1.0.0',
      last_seen: new Date().toISOString(),
      created: new Date().toISOString(),
      extras: { build: 'abc', storageGb: 12 },
    });

    const res = await stats(siteId, { ...range(1), window: 24 });
    const build = res.fields.find((f: any) => f.key === 'build');
    const storage = res.fields.find((f: any) => f.key === 'storageGb');
    expect(build.items).toEqual([{ value: 'abc', count: 1 }]);
    expect(storage.items).toEqual([{ value: 12, count: 1 }]);
  });

  it('lets a viewer read but not a stranger, and 400s a pageview site', async () => {
    const owner = await createUserClient('stats-owner');
    const viewer = await createUserClient('stats-viewer');
    const stranger = await createUserClient('stats-stranger');

    const slug = rand();
    const site = await owner.pb.collection('sites').create({
      name: 'Shared Instance',
      tracking_id: slug,
      endpoint_slug: slug,
      allowed_origins: [],
      kind: 'instance',
      created_by: owner.userId,
    });
    await owner.pb.collection('sites').update(site.id, { viewers: [viewer.userId] });

    const ok = await viewer.pb.send(`/api/ryni/sites/${site.id}/instance-stats`, { query: range(1) });
    expect(ok.totalInstances).toBe(0);

    await expect(stranger.pb.send(`/api/ryni/sites/${site.id}/instance-stats`, { query: range(1) })).rejects.toMatchObject({
      status: 403,
    });

    const pageviewId = await makeSite(null);
    await expect(admin.send(`/api/ryni/sites/${pageviewId}/instance-stats`, { query: range(1) })).rejects.toMatchObject({
      status: 400,
    });
  });
});
