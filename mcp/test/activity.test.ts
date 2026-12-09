import { it, expect, vi, afterEach } from 'vitest';
import { PbClient } from '../src/pb.js';
import { postReadEvent, READ_TOOLS } from '../src/tools.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('tags PocketBase API requests as MCP', async () => {
  const fetchMock = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
  const pb = new PbClient('http://pb.test');
  await pb.request('pb-token', '/api/collections/sites/records');
  const headers = new Headers((fetchMock.mock.calls[0] as any)[1].headers);
  expect(headers.get('X-Ryni-Source')).toBe('mcp');
});

it('keeps a tool header passed through the request init', async () => {
  const fetchMock = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
  const pb = new PbClient('http://pb.test');
  await pb.request('pb-token', '/api/collections/sites/records', {
    method: 'POST',
    body: JSON.stringify({ name: 'x' }),
    headers: { 'X-Ryni-Tool': 'sites_create' },
  });
  const headers = new Headers((fetchMock.mock.calls[0] as any)[1].headers);
  expect(headers.get('X-Ryni-Source')).toBe('mcp');
  expect(headers.get('X-Ryni-Tool')).toBe('sites_create');
  expect(headers.get('Content-Type')).toBe('application/json');
});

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
