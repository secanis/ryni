import { For, Show } from 'solid-js';
import type { InstanceRow } from '~/types';

function shortId(id: string): string {
  return id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function lastSeen(iso: string): string {
  const ms = Date.parse(iso);
  if (!ms) return '—';
  const mins = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

export default function InstanceTable(props: { rows: InstanceRow[] }) {
  return (
    <div class="p-4 bg-surface rounded-radius-card border border-border">
      <h3 class="font-medium mb-3">Instances</h3>
      <Show
        when={props.rows.length > 0}
        fallback={<p class="text-sm text-muted">No instances have reported yet.</p>}
      >
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="text-left text-muted">
                <th class="font-medium pb-2 pr-4">Instance</th>
                <th class="font-medium pb-2 pr-4">Version</th>
                <th class="font-medium pb-2 pr-4">Users</th>
                <th class="font-medium pb-2 pr-4">Deployment</th>
                <th class="font-medium pb-2">Last seen</th>
              </tr>
            </thead>
            <tbody>
              <For each={props.rows}>
                {(row) => (
                  <tr class="border-t border-border">
                    <td class="py-2 pr-4 font-mono" title={row.instance_id}>
                      {shortId(row.instance_id)}
                    </td>
                    <td class="py-2 pr-4 font-mono">{row.version || '—'}</td>
                    <td class="py-2 pr-4 font-mono tabular-nums">{row.active_users}</td>
                    <td class="py-2 pr-4">{row.deployment || '—'}</td>
                    <td class="py-2 text-muted">{lastSeen(row.last_seen)}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
    </div>
  );
}
