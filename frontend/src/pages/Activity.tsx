import { createSignal, For, onMount, Show } from 'solid-js';
import { listEvents } from '~/services/activity';
import { sitesStore } from '~/stores/sites';
import { auth } from '~/stores/auth';
import type { AuditEvent } from '~/types';
import ActivityRow from '~/components/activity/ActivityRow';

export default function Activity() {
  const [events, setEvents] = createSignal<AuditEvent[]>([]);
  const [totalItems, setTotalItems] = createSignal(0);
  const [page, setPage] = createSignal(1);
  const [site, setSite] = createSignal('');
  const [source, setSource] = createSignal('');
  const [actor, setActor] = createSignal('');
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal('');

  const perPage = 50;
  const totalPages = () => Math.max(1, Math.ceil(totalItems() / perPage));

  async function load(): Promise<void> {
    setLoading(true);
    setError('');
    try {
      const result = await listEvents({
        page: page(),
        site: site() || undefined,
        source: source() || undefined,
        actor: actor().trim() || undefined,
      });
      setEvents(result.items);
      setTotalItems(result.totalItems);
    } catch {
      setEvents([]);
      setTotalItems(0);
      setError('Could not load activity. Try again.');
    } finally {
      setLoading(false);
    }
  }

  function applyFilter(setter: (value: string) => void, value: string): void {
    setter(value);
    setPage(1);
    void load();
  }

  onMount(() => {
    void sitesStore.load();
    void load();
  });

  return (
    <div class="space-y-6">
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-2xl font-semibold">Activity</h1>
          <p class="text-sm text-muted mt-1">
            Read-only audit trail of changes made in the dashboard or through MCP.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          class="bg-accent text-accent-fg rounded-radius-sm px-4 py-2"
        >
          Refresh
        </button>
      </div>

      <div class="flex flex-wrap items-end gap-4">
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-muted">Site</span>
          <select
            value={site()}
            onChange={(e) => applyFilter(setSite, e.currentTarget.value)}
            class="bg-bg border border-border rounded-radius-sm px-3 py-2 text-sm"
          >
            <option value="">All sites</option>
            <For each={sitesStore.sites()}>
              {(s) => <option value={s.id}>{s.name}</option>}
            </For>
          </select>
        </label>

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-muted">Source</span>
          <select
            value={source()}
            onChange={(e) => applyFilter(setSource, e.currentTarget.value)}
            class="bg-bg border border-border rounded-radius-sm px-3 py-2 text-sm"
          >
            <option value="">All sources</option>
            <option value="dashboard">Dashboard</option>
            <option value="mcp">MCP</option>
            <option value="system">System</option>
          </select>
        </label>

        <Show when={auth.isSuperuser()}>
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-muted">Actor</span>
            <input
              type="text"
              value={actor()}
              placeholder="Actor id or email"
              onInput={(e) => applyFilter(setActor, e.currentTarget.value)}
              class="bg-bg border border-border rounded-radius-sm px-3 py-2 text-sm"
            />
          </label>
        </Show>
      </div>

      <Show when={error()}>
        <p class="text-sm text-danger">{error()}</p>
      </Show>

      <Show when={!loading()} fallback={<p class="text-muted">Loading…</p>}>
        <Show when={!error()}>
          <Show
            when={events().length > 0}
            fallback={<p class="text-muted">No activity yet. Changes made here or via MCP will appear here.</p>}
          >
            <div class="bg-surface rounded-radius-card border border-border px-4 py-2">
              <For each={events()}>{(event) => <ActivityRow event={event} />}</For>
            </div>

            <div class="flex items-center justify-between text-sm text-muted">
              <span>
                Page {page()} of {totalPages()} · {totalItems()} events
              </span>
              <div class="flex gap-2">
                <button
                  type="button"
                  disabled={page() <= 1}
                  onClick={() => {
                    setPage(page() - 1);
                    void load();
                  }}
                  class="border border-border rounded-radius-sm px-3 py-1 disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page() >= totalPages()}
                  onClick={() => {
                    setPage(page() + 1);
                    void load();
                  }}
                  class="border border-border rounded-radius-sm px-3 py-1 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  );
}
