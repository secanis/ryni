import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from '@solidjs/web';
import { flush } from 'solid-js';

const mock = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  revoke: vi.fn(),
  getFullList: vi.fn(),
}));

vi.mock('~/services/apiKeys', () => ({
  listApiKeys: mock.list,
  createApiKey: mock.create,
  revokeApiKey: mock.revoke,
}));

vi.mock('~/services/pocketbase', () => ({
  pb: { collection: () => ({ getFullList: mock.getFullList }) },
}));

import ApiKeysPanel from './ApiKeysPanel';

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  render(() => <ApiKeysPanel />, host);
  return host;
}

describe('ApiKeysPanel', () => {
  it('lists keys with prefix, scopes and a revoke action', async () => {
    mock.getFullList.mockResolvedValue([]);
    mock.list.mockResolvedValue([
      {
        id: 'k1',
        name: 'Claude Desktop',
        prefix: 'ryni_pat_abc123',
        scopes: ['mcp:read'],
        siteIds: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
      },
    ]);

    const host = mount();
    await vi.waitFor(() => expect(host.textContent).toContain('Claude Desktop'));
    expect(host.textContent).toContain('ryni_pat_abc123');
    expect(host.textContent).toContain('mcp:read');
    expect(host.querySelector('[aria-label="Revoke Claude Desktop"]')).not.toBeNull();
  });

  it('shows the new key once after creation', async () => {
    mock.getFullList.mockResolvedValue([]);
    mock.list.mockResolvedValue([]);
    mock.create.mockResolvedValue({
      key: 'ryni_pat_abc123_secret',
      apiKey: {
        id: 'k2',
        name: 'CI',
        prefix: 'ryni_pat_abc123',
        scopes: ['mcp:read'],
        siteIds: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
      },
    });

    const host = mount();
    await vi.waitFor(() => expect(host.querySelector('input')).not.toBeNull());
    const input = host.querySelector('input') as HTMLInputElement;
    input.value = 'CI';
    input.dispatchEvent(new Event('input', { bubbles: true })); flush();
    host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); flush();

    await vi.waitFor(() => expect(host.textContent).toContain('ryni_pat_abc123_secret'));
    expect(host.textContent).toContain('shown only once');
    expect(mock.create).toHaveBeenCalledWith({
      name: 'CI',
      scopes: ['mcp:read'],
      siteIds: null,
      expiresInDays: 90,
    });
  });

  it('shows the unavailable message when the MCP service is not reachable', async () => {
    mock.getFullList.mockResolvedValue([]);
    mock.list.mockRejectedValue(new Error('MCP API keys are not available on this instance'));

    const host = mount();
    await vi.waitFor(() =>
      expect(host.textContent).toContain('MCP API keys are not available on this instance'),
    );
  });
});
