import { describe, it, expect, beforeAll } from 'vitest';
import { getPbUrl } from '../setup';
import { createAdminClient } from './helpers/client';

const rand = () => Math.random().toString(36).slice(2, 8);

let admin: Awaited<ReturnType<typeof createAdminClient>>;

beforeAll(async () => {
  admin = await createAdminClient();
});

async function makeSite(kind: string | null, fields?: unknown[]): Promise<{ id: string; slug: string }> {
  const slug = rand();
  const site = await admin.collection('sites').create({
    name: 'Instance Site',
    tracking_id: slug,
    endpoint_slug: slug,
    allowed_origins: [],
    ...(kind ? { kind } : {}),
    ...(fields ? { fields } : {}),
  });
  return { id: site.id, slug };
}

function post(path: string, body: unknown) {
  return fetch(`${getPbUrl()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function pings(siteId: string) {
  return admin.collection('instance_pings').getList(1, 50, { filter: `site="${siteId}"` });
}

describe('instance ingest route', () => {
  it('creates one row per instance-hour and keeps the later values', async () => {
    const { id, slug } = await makeSite('instance');

    expect((await post(`/i/${slug}`, { instance_id: 'inst-aaaaaaaa', version: '1.0.0', activeUsers: 3 })).status).toBe(204);
    expect((await post(`/i/${slug}`, { instance_id: 'inst-aaaaaaaa', version: '1.0.1', activeUsers: 5 })).status).toBe(204);

    const list = await pings(id);
    expect(list.totalItems).toBe(1);
    expect(list.items[0].version).toBe('1.0.1');
    expect(list.items[0].active_users).toBe(5);
    expect(list.items[0].hour).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}$/);
  });

  it('rejects a malformed instance id and writes nothing', async () => {
    const { id, slug } = await makeSite('instance');
    const res = await post(`/i/${slug}`, { instance_id: 'short' });
    expect(res.status).toBe(400);
    expect((await pings(id)).totalItems).toBe(0);
  });

  it('clamps a negative activeUsers to zero, on insert and on update', async () => {
    const { id, slug } = await makeSite('instance');

    await post(`/i/${slug}`, { instance_id: 'inst-negative1', activeUsers: -4 });
    expect((await pings(id)).items[0].active_users).toBe(0);

    await post(`/i/${slug}`, { instance_id: 'inst-negative1', activeUsers: 5 });
    await post(`/i/${slug}`, { instance_id: 'inst-negative1', activeUsers: -4 });
    const rows = await pings(id);
    expect(rows.totalItems).toBe(1);
    expect(rows.items[0].active_users).toBe(0);
  });

  it('rejects a body larger than 4 KB', async () => {
    const { id, slug } = await makeSite('instance');
    const res = await post(`/i/${slug}`, { instance_id: 'inst-bigbody01', padding: 'x'.repeat(5000) });
    expect(res.status).not.toBe(204);
    expect((await pings(id)).totalItems).toBe(0);
  });

  it('404s cross-kind traffic in both directions', async () => {
    const pageview = await makeSite(null);
    expect((await post(`/i/${pageview.slug}`, { instance_id: 'inst-bbbbbbbb' })).status).toBe(404);
    expect((await pings(pageview.id)).totalItems).toBe(0);

    const instance = await makeSite('instance');
    const res = await fetch(`${getPbUrl()}/t/${instance.slug}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://x.example' },
      body: JSON.stringify({ visitor: 'v1', page: '/' }),
    });
    expect(res.status).toBe(404);
  });

  it('drops undeclared and wrong-typed fields', async () => {
    const { id, slug } = await makeSite('instance', [
      { key: 'build', type: 'string', label: 'Build' },
      { key: 'storageGb', type: 'number', label: 'Storage' },
    ]);

    const res = await post(`/i/${slug}`, {
      instance_id: 'inst-cccccccc',
      build: 'abc123',
      storageGb: 'lots',
      secret: 'nope',
    });
    expect(res.status).toBe(204);

    const [row] = (await pings(id)).items;
    expect(row.extras).toEqual({ build: 'abc123' });
  });

  it('clamps activeUsers and survives concurrent same-hour pings', async () => {
    const { id, slug } = await makeSite('instance');

    const [a, b] = await Promise.all([
      post(`/i/${slug}`, { instance_id: 'inst-dddddddd', activeUsers: -4 }),
      post(`/i/${slug}`, { instance_id: 'inst-dddddddd', activeUsers: 999999999 }),
    ]);
    expect([a.status, b.status]).toEqual([204, 204]);

    const list = await pings(id);
    expect(list.totalItems).toBe(1);
    expect(list.items[0].active_users).toBeGreaterThanOrEqual(0);
    expect(list.items[0].active_users).toBeLessThanOrEqual(10000000);
  });

  it('404s an unknown slug without a body', async () => {
    const res = await post('/i/doesnotexist', { instance_id: 'inst-eeeeeeee' });
    expect(res.status).toBe(404);
  });
});
