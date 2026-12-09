import { it, expect, vi, afterEach } from 'vitest';
import { PbClient } from '../src/pb.js';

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
