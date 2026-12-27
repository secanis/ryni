import { createMemo, For, Show, onSettled } from 'solid-js';
import { useNavigate } from '@solidjs/router';
import { sitesStore } from '~/stores/sites';
import SiteCard from '~/components/sites/SiteCard';

export default function Sites() {
  const navigate = useNavigate();
  onSettled(() => {
    void sitesStore.load();
  });

  const pageviewSites = createMemo(() => sitesStore.sites().filter((s) => s.kind !== 'instance'));
  const instanceSites = createMemo(() => sitesStore.sites().filter((s) => s.kind === 'instance'));

  return (
    <div class="space-y-8">
      <section>
        <div class="flex items-center justify-between mb-6">
          <h1 class="text-2xl font-semibold">Sites</h1>
          <button
            onClick={() => navigate('/sites/new')}
            class="bg-accent text-accent-fg rounded-radius-sm px-4 py-2"
          >
            Add site
          </button>
        </div>

        <Show when={!sitesStore.loading()} fallback={<p class="text-muted">Loading…</p>}>
          <Show
            when={pageviewSites().length > 0}
            fallback={<p class="text-muted">No sites yet. Add one to get started.</p>}
          >
            <div class="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
              <For each={pageviewSites()}>{(site) => <SiteCard site={site} />}</For>
            </div>
          </Show>
        </Show>
      </section>

      <section>
        <div class="flex items-center justify-between mb-6">
          <div>
            <h2 class="text-2xl font-semibold">Instance telemetry</h2>
            <p class="text-sm text-muted mt-1">
              Self-hosted applications reporting their version and user count, once an hour.
            </p>
          </div>
          <button
            onClick={() => navigate('/sites/new?kind=instance')}
            class="bg-accent text-accent-fg rounded-radius-sm px-4 py-2"
          >
            Add application
          </button>
        </div>

        <Show
          when={instanceSites().length > 0}
          fallback={
            <p class="text-muted">
              No applications yet. Create one to get a ping URL and a running-instances dashboard.
            </p>
          }
        >
          <div class="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
            <For each={instanceSites()}>{(site) => <SiteCard site={site} />}</For>
          </div>
        </Show>
      </section>
    </div>
  );
}
