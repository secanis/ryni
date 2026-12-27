import { createSignal, For, Show } from 'solid-js';
import { auth } from '~/stores/auth';
import ApiKeysPanel from '~/components/settings/ApiKeysPanel';
import ChangePasswordPanel from '~/components/settings/ChangePasswordPanel';
import OidcForm from '~/components/settings/OidcForm';
import BackupPanel from '~/components/settings/BackupPanel';
import McpPanel from '~/components/settings/McpPanel';
import TelemetryPanel from '~/components/settings/TelemetryPanel';

type Tab = 'apiKeys' | 'password' | 'oidc' | 'backup';

export default function Settings() {
  const [tab, setTab] = createSignal<Tab>(auth.isSuperuser() ? 'oidc' : 'apiKeys');

  const tabs = (): { id: Tab; label: string }[] =>
    auth.isSuperuser()
      ? [
          { id: 'oidc', label: 'OIDC / SSO' },
          { id: 'backup', label: 'Backup / Restore' },
          { id: 'apiKeys', label: 'API keys' },
          { id: 'password', label: 'Password' },
        ]
      : [
          { id: 'apiKeys', label: 'API keys' },
          { id: 'password', label: 'Password' },
        ];

  return (
    <div class="space-y-6 max-w-2xl">
      <h1 class="text-2xl font-semibold">Settings</h1>

      <Show when={auth.isSuperuser()}>
        <McpPanel />
        <TelemetryPanel />
      </Show>

      <div class="flex gap-1 border-b border-border">
        <For each={tabs()}>
          {(t) => (
            <button
              type="button"
              onClick={() => setTab(t.id)}
              class={`px-3 py-2 text-sm -mb-px border-b-2 transition-colors ${
                tab() === t.id
                  ? 'border-accent text-text font-medium'
                  : 'border-transparent text-muted hover:text-text'
              }`}
            >
              {t.label}
            </button>
          )}
        </For>
      </div>

      <Show when={tab() === 'oidc'}>
        <OidcForm />
      </Show>
      <Show when={tab() === 'backup'}>
        <BackupPanel />
      </Show>
      <Show when={tab() === 'apiKeys'}>
        <ApiKeysPanel />
      </Show>
      <Show when={tab() === 'password'}>
        <ChangePasswordPanel collection={auth.isSuperuser() ? '_superusers' : 'users'} />
      </Show>
    </div>
  );
}
