import { createSignal, Show } from 'solid-js';
import { useNavigate, useSearchParams } from '@solidjs/router';
import { sitesStore } from '~/stores/sites';
import { generateTrackingId } from '~/utils/snippet';
import Snippet from '~/components/sites/Snippet';
import CopyButton from '~/components/ui/CopyButton';
import type { Site, SiteKind } from '~/types';

export default function SiteNew() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const kind = (): SiteKind => (params.kind === 'instance' ? 'instance' : 'pageview');

  const [name, setName] = createSignal('');
  const [trackingId] = createSignal(generateTrackingId());
  const [origins, setOrigins] = createSignal('');
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [created, setCreated] = createSignal<Site | null>(null);

  // The Rýni origin is this frontend's origin (it serves the tracker and proxies /t/).
  const server = () => window.location.origin;

  const curl = (site: Site) =>
    [
      `curl -X POST ${server()}/i/${site.tracking_id} \\`,
      "  -H 'Content-Type: application/json' \\",
      `  -d '{"instance_id":"<random-uuid>","version":"1.0.0","activeUsers":0}'`,
    ].join('\n');

  async function onSubmit(e: Event) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const site = await sitesStore.create({
        name: name(),
        tracking_id: trackingId(),
        endpoint_slug: trackingId(),
        allowed_origins:
          kind() === 'instance'
            ? []
            : origins()
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
        tracking_mode: 'standard',
        kind: kind(),
        ...(kind() === 'instance' ? { fields: [] } : {}),
      });
      setCreated(site);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create site');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 class="text-2xl font-semibold mb-6">{kind() === 'instance' ? 'Add instance' : 'Add site'}</h1>

      <Show
        when={!created()}
        fallback={
          <Show
            when={kind() === 'instance'}
            fallback={
              <Snippet
                input={{ server: server(), site: trackingId(), detailed: false }}
                onDone={() => navigate('/')}
              />
            }
          >
            <div class="space-y-4 max-w-2xl">
              <div class="p-4 bg-surface rounded-radius-card border border-border">
                <div class="flex items-center justify-between mb-2">
                  <h2 class="font-semibold">Ping from your application</h2>
                  <CopyButton text={curl(created()!)} label="Copy" />
                </div>
                <pre class="text-xs bg-surface-2 p-3 rounded overflow-x-auto">{curl(created()!)}</pre>
                <p class="text-xs text-muted mt-2">
                  Send it once an hour (or once a day). Undeclared fields are ignored; add fields in the
                  site settings to collect more.
                </p>
              </div>
              <button
                onClick={() => navigate('/')}
                class="bg-accent text-accent-fg rounded-radius-sm px-4 py-2"
              >
                Done
              </button>
            </div>
          </Show>
        }
      >
        <form onSubmit={onSubmit} class="space-y-4 max-w-md">
          <div>
            <label for="name" class="block text-sm mb-1">
              Name
            </label>
            <input
              id="name"
              value={name()}
              onInput={(e) => setName(e.currentTarget.value)}
              class="w-full border border-border rounded-radius-sm px-3 py-2 bg-surface dark:bg-surface-2"
              required
            />
          </div>
          <div>
            <label class="block text-sm mb-1">Tracking id</label>
            <input
              value={trackingId()}
              readOnly
              class="w-full border border-border rounded-radius-sm px-3 py-2 font-mono bg-surface-2"
            />
          </div>
          <Show when={kind() !== 'instance'}>
            <div>
              <label for="origins" class="block text-sm mb-1">
                Allowed origins (Variant A, comma-separated)
              </label>
              <input
                id="origins"
                value={origins()}
                placeholder="https://mysite.example"
                onInput={(e) => setOrigins(e.currentTarget.value)}
                class="w-full border border-border rounded-radius-sm px-3 py-2 bg-surface dark:bg-surface-2"
              />
            </div>
          </Show>
          {error() && <p class="text-danger text-sm">{error()}</p>}
          <button
            type="submit"
            disabled={busy()}
            class="bg-accent text-accent-fg rounded-radius-sm px-4 py-2 disabled:opacity-50"
          >
            {busy() ? 'Creating…' : kind() === 'instance' ? 'Create application' : 'Create site'}
          </button>
        </form>
      </Show>
    </div>
  );
}
