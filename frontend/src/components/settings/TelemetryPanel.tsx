import { createSignal, onSettled, Show } from 'solid-js';
import { RefreshCw, Share2, TriangleAlert } from '@lucide/solid';
import { pb } from '~/services/pocketbase';
import CopyButton from '~/components/ui/CopyButton';

// Superuser-only anonymous instance telemetry card. Mirrors the STJÓRNA
// opt-out model: absent/false telemetry_disabled means enabled. Controls stay
// disabled until the settings row has loaded so a failed request can never
// invert the real opt-out state.

interface InstanceSettingsRow {
  id: string;
  telemetry_disabled?: boolean;
  telemetry_instance_id?: string;
  telemetry_last_ping?: string;
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

function randomInstanceId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export default function TelemetryPanel() {
  const [loading, setLoading] = createSignal(true);
  const [loaded, setLoaded] = createSignal(false);
  const [rowId, setRowId] = createSignal<string | null>(null);
  const [enabled, setEnabled] = createSignal(false);
  const [instanceId, setInstanceId] = createSignal('');
  const [lastPing, setLastPing] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [rotating, setRotating] = createSignal(false);
  const [status, setStatus] = createSignal('');
  const [error, setError] = createSignal('');

  async function load() {
    try {
      const res = await pb.collection('instance_settings').getList(1, 1);
      const row = res.items[0] as InstanceSettingsRow | undefined;
      if (row) {
        setRowId(row.id);
        setEnabled(row.telemetry_disabled !== true);
        setInstanceId(String(row.telemetry_instance_id || ''));
        setLastPing(String(row.telemetry_last_ping || ''));
      } else {
        setRowId(null);
        setEnabled(true);
        setInstanceId('');
        setLastPing('');
      }
      setLoaded(true);
      setError('');
    } catch (err) {
      setError(errorText(err, 'Failed to load telemetry settings.'));
    } finally {
      setLoading(false);
    }
  }

  onSettled(() => {
    void load();
  });

  async function toggle(next: boolean) {
    setEnabled(next);
    setSaving(true);
    setStatus('');
    setError('');
    try {
      if (rowId()) {
        await pb.collection('instance_settings').update(rowId()!, {
          telemetry_disabled: !next,
        });
      } else {
        const created = await pb.collection('instance_settings').create({
          telemetry_disabled: !next,
        });
        setRowId(created.id);
      }
      setStatus('Instance settings saved.');
      setTimeout(() => setStatus(''), 3000);
    } catch (err) {
      setEnabled(!next);
      setError(errorText(err, 'Failed to save telemetry settings.'));
    } finally {
      setSaving(false);
    }
  }

  async function rotate() {
    if (
      !window.confirm(
        'Rotate the instance ID? This also re-enables telemetry and sends a ping under the new identity. RÝNI will treat this instance as new; the old ID stays in existing statistics. This cannot be undone.',
      )
    ) {
      return;
    }
    setRotating(true);
    setStatus('');
    setError('');
    try {
      const id = randomInstanceId();
      if (rowId()) {
        await pb.collection('instance_settings').update(rowId()!, {
          telemetry_instance_id: id,
          telemetry_last_ping: '',
          telemetry_disabled: false,
        });
      } else {
        const created = await pb.collection('instance_settings').create({
          telemetry_instance_id: id,
          telemetry_last_ping: '',
          telemetry_disabled: false,
        });
        setRowId(created.id);
      }
      setEnabled(true);
      setInstanceId(id);
      setLastPing('');
      setStatus('Instance ID rotated.');
      setTimeout(() => setStatus(''), 3000);

      const res = await pb.send('/api/ryni/telemetry/ping', {
        method: 'POST',
        body: { force: true },
      });
      if (res && res.ok) {
        await load();
      } else {
        setError(String((res && res.error) || 'Something went wrong.'));
      }
    } catch (err) {
      setError(errorText(err, 'Failed to save telemetry settings.'));
    } finally {
      setRotating(false);
    }
  }

  function formattedLastPing(): string {
    const raw = lastPing();
    if (!raw) return 'Never';
    const date = new Date(raw.replace(' ', 'T'));
    if (Number.isNaN(date.getTime())) return 'Never';
    return date.toLocaleString();
  }

  return (
    <section class="rounded-radius-card border border-border bg-surface p-4">
      <div class="flex items-start gap-3">
        <Show
          when={!error() || loaded()}
          fallback={<TriangleAlert size={18} class="mt-0.5 shrink-0 text-warn" />}
        >
          <Share2 size={18} class="mt-0.5 shrink-0 text-accent" />
        </Show>
        <div class="min-w-0 flex-1 space-y-4">
          <div>
            <h2 class="font-medium">Anonymous usage statistics</h2>
            <p class="mt-1 text-sm text-muted">
              One daily ping with this instance's version, commit and deployment type. No names,
              URLs, site or analytics data.
            </p>
          </div>

          <Show when={loading()}>
            <p class="text-sm text-muted">Loading…</p>
          </Show>

          <Show when={!loading()}>
            <div class="flex items-center gap-3">
              <input
                id="ryni-telemetry-enabled"
                type="checkbox"
                checked={enabled()}
                onChange={(e) => void toggle(e.currentTarget.checked)}
                disabled={saving() || !loaded()}
                class="h-4 w-4 rounded border-border accent-[var(--accent)]"
              />
              <label for="ryni-telemetry-enabled" class="text-sm font-medium">
                Send anonymous usage statistics
              </label>
            </div>

            <p class="text-xs text-muted">
              <code class="font-mono">RYNI_TELEMETRY=0</code> disables telemetry regardless of this
              setting.
            </p>

            <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <div class="mb-1 text-sm font-medium">Instance ID</div>
                <div class="flex items-center gap-2 rounded-radius-sm border border-border bg-surface-2 px-3 py-2">
                  <code class="min-w-0 flex-1 break-all font-mono text-xs">
                    {instanceId() || 'None'}
                  </code>
                  <Show when={instanceId()}>
                    <CopyButton text={instanceId()} label="Copy instance ID" />
                  </Show>
                </div>
              </div>
              <div>
                <div class="mb-1 text-sm font-medium">Last ping</div>
                <div class="rounded-radius-sm border border-border bg-surface-2 px-3 py-2 text-sm">
                  {formattedLastPing()}
                </div>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void rotate()}
                disabled={rotating() || !loaded() || saving()}
                class="inline-flex items-center gap-2 rounded-radius-sm border border-border px-4 py-2 text-sm hover:bg-surface-2 disabled:opacity-50"
              >
                <RefreshCw size={16} />
                {rotating() ? 'Rotating…' : 'Rotate instance ID'}
              </button>
            </div>

            <Show when={error()}>
              <p class="rounded-radius-sm border border-danger bg-surface-2 p-3 text-sm text-danger">
                {error()}
              </p>
            </Show>
            <Show when={status()}>
              <p class="rounded-radius-sm border border-accent bg-surface-2 p-3 text-sm text-accent">
                {status()}
              </p>
            </Show>
          </Show>
        </div>
      </div>
    </section>
  );
}
