import { createSignal, For, onSettled, Show } from 'solid-js';
import { KeyRound, Trash2 } from '@lucide/solid';
import CopyButton from '~/components/ui/CopyButton';
import { pb } from '~/services/pocketbase';
import { createApiKey, listApiKeys, revokeApiKey, type ApiKey } from '~/services/apiKeys';
import type { Site } from '~/types';

const SCOPES = [
  { id: 'mcp:read', label: 'Read stats, telemetry and sites' },
  { id: 'mcp:write', label: 'Create and update sites' },
  { id: 'mcp:delete', label: 'Delete sites' },
] as const;

const field = 'w-full border border-border rounded-radius-sm px-3 py-2 bg-surface dark:bg-surface-2';

export default function ApiKeysPanel() {
  const [keys, setKeys] = createSignal<ApiKey[]>([]);
  const [sites, setSites] = createSignal<Site[]>([]);
  const [name, setName] = createSignal('');
  const [scopes, setScopes] = createSignal<string[]>(['mcp:read']);
  const [siteIds, setSiteIds] = createSignal<string[]>([]);
  const [expiresInDays, setExpiresInDays] = createSignal(90);
  const [createdKey, setCreatedKey] = createSignal('');
  const [error, setError] = createSignal('');
  const [message, setMessage] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  async function load() {
    setError('');
    try {
      setKeys(await listApiKeys());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load API keys');
    }
    try {
      setSites((await pb.collection('sites').getFullList({ sort: '-created' })) as unknown as Site[]);
    } catch {
      /* site restriction is optional */
    }
  }

  onSettled(() => {
    void load();
  });

  function toggleScope(scope: string) {
    setScopes((current) =>
      current.includes(scope) ? current.filter((value) => value !== scope) : [...current, scope],
    );
  }

  function toggleSite(id: string) {
    setSiteIds((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  }

  async function onCreate(e: Event) {
    e.preventDefault();
    setError('');
    setMessage('');
    setCreatedKey('');
    if (!name().trim()) {
      setError('Give the key a name');
      return;
    }
    if (!scopes().length) {
      setError('Select at least one scope');
      return;
    }
    setBusy(true);
    try {
      const created = await createApiKey({
        name: name().trim(),
        scopes: scopes(),
        siteIds: siteIds().length ? siteIds() : null,
        expiresInDays: expiresInDays() || null,
      });
      setCreatedKey(created.key);
      setMessage('API key created. Copy it now — it is shown only once.');
      setName('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create API key');
    } finally {
      setBusy(false);
    }
  }

  async function onRevoke(key: ApiKey) {
    if (!window.confirm(`Revoke API key "${key.name}"? Clients using it will stop working.`)) return;
    setError('');
    setCreatedKey('');
    try {
      await revokeApiKey(key.id);
      setMessage(`Revoked ${key.name}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke API key');
    }
  }

  return (
    <section class="space-y-6 max-w-2xl">
      <div>
        <h2 class="font-medium flex items-center gap-2">
          <KeyRound size={18} /> API keys
        </h2>
        <p class="mt-1 text-sm text-muted">
          Personal credentials for MCP clients and scripts. Keys inherit your current site permissions
          and can never do more than your account.
        </p>
      </div>

      <Show when={createdKey()}>
        <div class="rounded-radius-sm border border-accent/40 bg-surface-2 p-3 space-y-2">
          <p class="text-sm text-accent">{message()}</p>
          <div class="flex items-center gap-2">
            <code class="min-w-0 flex-1 break-all font-mono text-sm">{createdKey()}</code>
            <CopyButton text={createdKey()} label="Copy API key" />
          </div>
        </div>
      </Show>

      <Show when={error()}>
        <p class="text-danger text-sm">{error()}</p>
      </Show>
      <Show when={message() && !createdKey()}>
        <p class="text-accent text-sm">{message()}</p>
      </Show>

      <form onSubmit={onCreate} class="space-y-4 rounded-radius-card border border-border bg-surface p-4">
        <div>
          <label class="block text-sm mb-1">Name</label>
          <input
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
            placeholder="Claude Desktop"
            class={field}
            required
          />
        </div>

        <div>
          <div class="block text-sm mb-1">Scopes</div>
          <div class="space-y-1.5">
            <For each={SCOPES}>
              {(scope) => (
                <label class="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={scopes().includes(scope.id)}
                    onChange={() => toggleScope(scope.id)}
                  />
                  <span>{scope.label}</span>
                  <code class="text-xs text-muted">{scope.id}</code>
                </label>
              )}
            </For>
          </div>
        </div>

        <div>
          <label class="block text-sm mb-1">Expiry</label>
          <select
            value={String(expiresInDays())}
            onChange={(e) => setExpiresInDays(Number(e.currentTarget.value))}
            class={field}
          >
            <option value="30">30 days</option>
            <option value="90">90 days</option>
            <option value="365">1 year</option>
            <option value="0">Never</option>
          </select>
        </div>

        <Show when={sites().length}>
          <div>
            <div class="block text-sm mb-1">Limit to sites (optional)</div>
            <p class="text-xs text-muted mb-1">Leave all unchecked to allow every site you can access.</p>
            <div class="space-y-1.5 max-h-40 overflow-auto">
              <For each={sites()}>
                {(site) => (
                  <label class="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={siteIds().includes(site.id)}
                      onChange={() => toggleSite(site.id)}
                    />
                    <span class="truncate">{site.name}</span>
                  </label>
                )}
              </For>
            </div>
          </div>
        </Show>

        <button
          type="submit"
          disabled={busy()}
          class="bg-accent text-accent-fg rounded-radius-sm px-4 py-2 disabled:opacity-50"
        >
          {busy() ? 'Creating…' : 'Create key'}
        </button>
      </form>

      <div class="rounded-radius-card border border-border bg-surface">
        <Show
          when={keys().length}
          fallback={<p class="p-4 text-sm text-muted">No API keys yet.</p>}
        >
          <table class="w-full text-sm">
            <thead class="text-left text-xs text-muted uppercase">
              <tr class="border-b border-border">
                <th class="px-4 py-2">Name</th>
                <th class="px-4 py-2">Key</th>
                <th class="px-4 py-2">Scopes</th>
                <th class="px-4 py-2">Last used</th>
                <th class="px-4 py-2">Expires</th>
                <th class="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              <For each={keys()}>
                {(key) => (
                  <tr class="border-b border-border last:border-0">
                    <td class="px-4 py-2">{key.name}</td>
                    <td class="px-4 py-2 font-mono text-xs">{key.prefix}…</td>
                    <td class="px-4 py-2 text-xs text-muted">{key.scopes.join(', ')}</td>
                    <td class="px-4 py-2 text-xs text-muted">
                      {key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleDateString() : 'Never'}
                    </td>
                    <td class="px-4 py-2 text-xs text-muted">
                      {key.revokedAt
                        ? 'Revoked'
                        : key.expiresAt
                          ? new Date(key.expiresAt).toLocaleDateString()
                          : 'Never'}
                    </td>
                    <td class="px-4 py-2 text-right">
                      <Show when={!key.revokedAt}>
                        <button
                          type="button"
                          aria-label={`Revoke ${key.name}`}
                          onClick={() => void onRevoke(key)}
                          class="text-danger hover:opacity-70"
                        >
                          <Trash2 size={15} />
                        </button>
                      </Show>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Show>
      </div>
    </section>
  );
}
