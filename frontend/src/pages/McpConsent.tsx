import { createEffect, createSignal, For, Show } from 'solid-js';
import { Navigate } from '@solidjs/router';
import { Server, TriangleAlert } from 'lucide-solid';
import { auth } from '~/stores/auth';
import { pb } from '~/services/pocketbase';

interface ConsentContext {
  requestId: string;
  csrf: string;
  client: { name: string; uri: string | null };
  redirectHost: string;
  scopes: string[];
}

const SCOPE_TEXT: Record<string, string> = {
  'mcp:read': 'Read your sites, visitor statistics and instance telemetry',
  'mcp:write': 'Create and update sites',
  'mcp:delete': 'Delete sites and all their analytics records',
  offline_access: 'Stay connected and refresh access without signing in again',
};

export default function McpConsent() {
  const [context, setContext] = createSignal<ConsentContext | null>(null);
  const [error, setError] = createSignal('');
  const [started, setStarted] = createSignal(false);

  const next = () => `${window.location.pathname}${window.location.search}`;
  const loginUrl = () => `/login?next=${encodeURIComponent(next())}`;

  createEffect(() => {
    if (!auth.ready() || started()) return;
    setStarted(true);
    if (!auth.isAuthenticated()) return;
    if (auth.isSuperuser()) {
      setError('Superuser accounts cannot authorize MCP clients. Sign in as a regular user.');
      return;
    }
    void start();
  });

  async function start() {
    const params = Object.fromEntries(new URLSearchParams(window.location.search).entries());
    if (!params.client_id) {
      setError('This is not a valid MCP authorization request.');
      return;
    }
    try {
      const response = await fetch('/oauth/consent/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ pbToken: pb.authStore.token, params }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body?.message || `Authorization request failed (${response.status})`);
      }
      setContext(body as ConsentContext);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authorization request failed');
    }
  }

  return (
    <div class="min-h-screen flex items-center justify-center bg-bg p-4">
      <Show when={auth.ready()} fallback={<p class="text-muted">Loading…</p>}>
        <Show when={auth.isAuthenticated()} fallback={<Navigate href={loginUrl()} />}>
          <div class="w-full max-w-lg rounded-radius-card border border-border bg-surface p-6 shadow space-y-4">
            <div class="flex items-center gap-2">
              <Server size={20} class="text-accent" />
              <h1 class="text-xl font-semibold">Authorize MCP client</h1>
            </div>

            <Show when={!context() && !error()}>
              <p class="text-sm text-muted">Checking authorization request…</p>
            </Show>

            <Show when={error()}>
              <div class="flex items-start gap-2 rounded-radius-sm border border-danger/40 bg-surface-2 p-3">
                <TriangleAlert size={16} class="mt-0.5 shrink-0 text-danger" />
                <p class="text-sm text-danger">{error()}</p>
              </div>
            </Show>

            <Show when={context()}>
              {(ctx) => (
                <>
                  <p class="text-sm text-muted">
                    <strong class="text-text">{ctx().client.name}</strong> wants to access your RÝNI
                    account and will return to <code class="font-mono">{ctx().redirectHost}</code>.
                  </p>
                  <ul class="space-y-1 rounded-radius-sm border border-border bg-surface-2 p-3 text-sm">
                    <For each={ctx().scopes}>
                      {(scope) => (
                        <li class="flex gap-2">
                          <span class="text-accent">•</span>
                          <span>{SCOPE_TEXT[scope] || scope}</span>
                        </li>
                      )}
                    </For>
                  </ul>
                  <p class="text-xs text-muted">Signed in as {auth.user()?.email}.</p>
                  <div class="flex gap-2">
                    <form method="post" action="/oauth/consent/confirm" class="flex-1">
                      <input type="hidden" name="request_id" value={ctx().requestId} />
                      <input type="hidden" name="csrf" value={ctx().csrf} />
                      <button
                        type="submit"
                        class="w-full bg-accent text-accent-fg rounded-radius-sm px-4 py-2"
                      >
                        Allow
                      </button>
                    </form>
                    <form method="post" action="/oauth/consent/deny" class="flex-1">
                      <input type="hidden" name="request_id" value={ctx().requestId} />
                      <input type="hidden" name="csrf" value={ctx().csrf} />
                      <button
                        type="submit"
                        class="w-full border border-border rounded-radius-sm px-4 py-2 text-text hover:bg-surface-2"
                      >
                        Deny
                      </button>
                    </form>
                  </div>
                </>
              )}
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  );
}
