import { createSignal, onSettled, Show } from 'solid-js';
import { Server, TriangleAlert } from '@lucide/solid';
import CopyButton from '~/components/ui/CopyButton';
import { getMcpConfig, isSameOrigin, mcpHealthUrl } from '~/services/mcp';

type Health = 'unknown' | 'checking' | 'available' | 'unavailable';

const HEALTH_LABEL: Record<Exclude<Health, 'unknown'>, string> = {
  checking: 'Checking…',
  available: 'Available',
  unavailable: 'Not reachable',
};

// Superuser-only MCP status card on the Settings page. The chart deploys the
// sidecar when enabled; this card shows the configured endpoint and probes its
// public health route so a broken/down sidecar is visible instead of leaving
// MCP clients to fail silently.
export default function McpPanel() {
  const config = getMcpConfig();
  const [health, setHealth] = createSignal<Health>('unknown');

  async function checkHealth() {
    if (!config.enabled || !config.url) return;
    const url = mcpHealthUrl(config.url);
    // External endpoints are not probed: the CSP is same-origin and their
    // health route/CORS policy is outside this chart's control.
    if (!url || !isSameOrigin(url)) return;

    setHealth('checking');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      setHealth(res.ok ? 'available' : 'unavailable');
    } catch {
      setHealth('unavailable');
    } finally {
      clearTimeout(timer);
    }
  }

  onSettled(() => {
    void checkHealth();
  });

  return (
    <section class="rounded-radius-card border border-border bg-surface p-4">
      <div class="flex items-start gap-3">
        <Show
          when={config.enabled && config.url}
          fallback={<TriangleAlert size={18} class="mt-0.5 shrink-0 text-warn" />}
        >
          <Server size={18} class="mt-0.5 shrink-0 text-accent" />
        </Show>

        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="font-medium">MCP integration</h2>
            <Show when={config.enabled && config.url && health() !== 'unknown'}>
              <span
                class={`text-xs ${
                  health() === 'available'
                    ? 'text-accent'
                    : health() === 'unavailable'
                      ? 'text-danger'
                      : 'text-muted'
                }`}
              >
                {HEALTH_LABEL[health() as Exclude<Health, 'unknown'>]}
              </span>
            </Show>
          </div>

          <Show when={!config.enabled}>
            <p class="mt-1 text-sm text-warn">MCP is not available on this instance.</p>
            <p class="mt-1 text-sm text-muted">
              The deployment has MCP disabled. Set <code class="font-mono">mcp.enabled=true</code>{' '}
              in the Helm values to deploy and advertise the MCP sidecar.
            </p>
          </Show>

          <Show when={config.enabled && !config.url}>
            <p class="mt-1 text-sm text-warn">
              MCP is enabled but no endpoint URL is configured.
            </p>
            <p class="mt-1 text-sm text-muted">
              Set <code class="font-mono">mcp.url</code> in the Helm values, or enable ingress so
              the chart can derive <code class="font-mono">https://&lt;host&gt;/mcp</code>.
            </p>
          </Show>

          <Show when={config.enabled && config.url}>
            <p class="mt-1 text-sm text-muted">
              {health() === 'unavailable'
                ? 'The endpoint is configured but did not respond to its health check.'
                : 'MCP clients can connect to this endpoint. Authentication uses OAuth when the client supports it, or a personal API key otherwise.'}
            </p>
            <div class="mt-3 flex items-center gap-2 rounded-radius-sm border border-border bg-surface-2 px-3 py-2">
              <code class="min-w-0 flex-1 break-all font-mono text-sm">{config.url}</code>
              <CopyButton text={config.url} label="Copy MCP endpoint" />
            </div>
          </Show>
        </div>
      </div>
    </section>
  );
}
