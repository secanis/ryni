import Modal from '~/components/ui/Modal';
import Snippet from '~/components/sites/Snippet';
import CopyButton from '~/components/ui/CopyButton';
import { trackingModeOf } from '~/utils/privacy';
import type { Site } from '~/types';

// Read-only integration snippet for an existing site, in its own dialog so the
// settings form stays short. Instance sites get a curl ping instead of the
// browser script.
export default function TrackingCodeDialog(props: { site: Site; onClose: () => void }) {
  const isInstance = () => props.site.kind === 'instance';
  const server = () => window.location.origin.replace(/\/+$/, '');

  const curl = () =>
    [
      `curl -X POST ${server()}/i/${props.site.endpoint_slug} \\`,
      "  -H 'Content-Type: application/json' \\",
      `  -d '${JSON.stringify({
        instance_id: '<random-uuid>',
        version: '1.0.0',
        activeUsers: 0,
        ...Object.fromEntries((props.site.fields || []).map((f) => [f.key, f.type === 'number' ? 0 : f.type === 'boolean' ? false : 'value'])),
      })}'`,
    ].join('\n');

  return (
    <Modal title={isInstance() ? 'Ping setup' : 'Tracking code'} onClose={props.onClose}>
      {isInstance() ? (
        <div class="space-y-4 max-w-2xl">
          <div class="p-4 bg-surface rounded-radius-card border border-border">
            <div class="flex items-center justify-between mb-2">
              <h2 class="font-semibold">Hourly ping</h2>
              <CopyButton text={curl()} label="Copy" />
            </div>
            <pre class="text-xs bg-surface-2 p-3 rounded overflow-x-auto">{curl()}</pre>
            <p class="text-xs text-muted mt-2">
              Send at most once an hour. Repeats in the same hour overwrite the earlier values, so
              retries are safe. No credential is needed — the URL is the key.
            </p>
          </div>

          <div class="p-4 bg-surface rounded-radius-card border border-border">
            <h2 class="font-semibold mb-2">Accepted fields</h2>
            <ul class="text-sm space-y-1">
              <li>
                <code class="font-mono">instance_id</code> — required, 8–64 chars, stable per install
              </li>
              <li>
                <code class="font-mono">version</code>, <code class="font-mono">deployment</code> — free
                text
              </li>
              <li>
                <code class="font-mono">activeUsers</code> — integer
              </li>
              {(props.site.fields || []).map((f) => (
                <li>
                  <code class="font-mono">{f.key}</code> — {f.type}
                  {f.label && f.label !== f.key ? ` (${f.label})` : ''}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <Snippet
          input={{
            server: window.location.origin,
            site: props.site.tracking_id,
            detailed: false,
            mode: trackingModeOf(props.site.tracking_mode),
          }}
        />
      )}
    </Modal>
  );
}
