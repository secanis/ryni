import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'solid-js/web';

import McpPanel from './McpPanel';

function setMcpConfig(mcp: { enabled: boolean; url: string }) {
  window.__RYNI_CONFIG__ = { pbUrl: '', mcp };
}

afterEach(() => {
  document.body.innerHTML = '';
  delete window.__RYNI_CONFIG__;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  render(() => <McpPanel />, host);
  return host;
}

describe('McpPanel', () => {
  it('shows MCP as unavailable when the deployment disables it', () => {
    setMcpConfig({ enabled: false, url: '' });
    const host = mount();

    expect(host.textContent).toContain('MCP is not available on this instance');
    expect(host.textContent).toContain('mcp.enabled=true');
  });

  it('warns when MCP is enabled without an endpoint URL', () => {
    setMcpConfig({ enabled: true, url: '' });
    const host = mount();

    expect(host.textContent).toContain('MCP is enabled but no endpoint URL is configured');
    expect(host.textContent).toContain('mcp.url');
  });

  it('shows the configured endpoint and a copy action', () => {
    setMcpConfig({ enabled: true, url: 'https://analytics.example.com/mcp' });
    const host = mount();

    expect(host.textContent).toContain('https://analytics.example.com/mcp');
    expect(host.textContent).toContain('MCP clients can connect');
    expect(host.querySelector('[aria-label="Copy MCP endpoint"]')).not.toBeNull();
  });

  it('reports the sidecar as available when its health route responds', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    setMcpConfig({ enabled: true, url: `${window.location.origin}/mcp` });
    const host = mount();

    await vi.waitFor(() => {
      expect(host.textContent).toContain('Available');
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${window.location.origin}/mcp/healthz`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('reports the sidecar as unreachable when its health route fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    setMcpConfig({ enabled: true, url: `${window.location.origin}/mcp` });
    const host = mount();

    await vi.waitFor(() => {
      expect(host.textContent).toContain('Not reachable');
    });
    expect(host.textContent).toContain('did not respond to its health check');
  });
});
