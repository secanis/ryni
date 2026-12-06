// MCP runtime configuration. The Helm chart (or Docker Compose env) writes
// `mcp.enabled` and `mcp.url` into /config.js at container start. The values
// are static for the life of the page, so this is a plain read, not a store.

export interface McpConfig {
  enabled: boolean;
  url: string;
}

export function getMcpConfig(): McpConfig {
  const runtime = typeof window !== 'undefined' ? window.__RYNI_CONFIG__?.mcp : undefined;
  return {
    enabled: runtime?.enabled === true,
    url: (runtime?.url || '').trim(),
  };
}

// Health endpoint exposed by the sidecar through the same-origin proxy
// (`/mcp` -> `/mcp/healthz` -> sidecar `/healthz`).
export function mcpHealthUrl(mcpUrl: string): string {
  try {
    const endpoint = new URL(mcpUrl);
    const path = endpoint.pathname.replace(/\/+$/, '');
    return new URL(`${path}/healthz`, endpoint.origin).toString();
  } catch {
    return '';
  }
}

export function isSameOrigin(url: string): boolean {
  try {
    return new URL(url, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}
