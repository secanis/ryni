import { createSignal, For, Show } from 'solid-js';
import type { AuditEvent, AuditSource } from '~/types';
import { relativeTime } from '~/utils/relativeTime';

const SOURCE_LABELS: Record<AuditSource, string> = {
  dashboard: 'Dashboard',
  mcp: 'MCP',
  system: 'System',
};

export function sourceLabel(source: AuditSource): string {
  return SOURCE_LABELS[source] ?? source;
}

// `site.updated` → "updated site", `apikey.revoked` → "revoked API key".
// Unknown actions fall back to a readable dotted form.
const ACTION_PHRASES: Record<string, string> = {
  'site.created': 'created site',
  'site.updated': 'updated site',
  'site.deleted': 'deleted site',
  'apikey.created': 'created API key',
  'apikey.revoked': 'revoked API key',
  'backup.created': 'created backup',
  'backup.downloaded': 'downloaded backup',
  'backup.restored': 'restored backup',
};

function actionPhrase(action: string): string {
  return ACTION_PHRASES[action] ?? action.replace(/[._]/g, ' ');
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export default function ActivityRow(props: { event: AuditEvent }) {
  const [expanded, setExpanded] = createSignal(false);
  const changes = () => props.event.changes ?? [];

  return (
    <div class="py-3 border-b border-border">
      <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
        <span class="font-medium">{props.event.actor_label || 'Unknown actor'}</span>
        <span class="text-muted">{actionPhrase(props.event.action)}</span>
        <Show when={props.event.target_label || props.event.site_label}>
          <span class="font-medium">{props.event.target_label || props.event.site_label}</span>
        </Show>
        <span class="px-2 py-0.5 text-xs border border-border rounded-radius-sm bg-surface-2 text-muted">
          {sourceLabel(props.event.source)}
        </span>
        <span
          class="ml-auto text-xs text-muted"
          title={Number.isNaN(Date.parse(props.event.created))
            ? props.event.created
            : new Date(props.event.created).toLocaleString()}
        >
          {relativeTime(props.event.created)}
        </span>
      </div>

      <Show when={changes().length > 0}>
        <div class="flex flex-wrap items-center gap-2 mt-2">
          <For each={changes()}>
            {(change) => (
              <span class="px-2 py-0.5 text-xs font-mono border border-border rounded-radius-sm text-muted">
                {change.field}
              </span>
            )}
          </For>
          <button
            type="button"
            onClick={() => setExpanded(!expanded())}
            class="text-xs text-accent hover:underline"
          >
            {expanded() ? 'Hide changes' : 'Show changes'}
          </button>
        </div>

        <Show when={expanded()}>
          <dl class="mt-2 space-y-1 text-xs">
            <For each={changes()}>
              {(change) => (
                <div class="flex flex-wrap gap-x-2">
                  <dt class="font-mono text-muted">{change.field}:</dt>
                  <dd>
                    <span class="line-through text-muted">{formatValue(change.before)}</span>
                    <span class="mx-1 text-muted">→</span>
                    <span>{formatValue(change.after)}</span>
                  </dd>
                </div>
              )}
            </For>
          </dl>
        </Show>
      </Show>
    </div>
  );
}
