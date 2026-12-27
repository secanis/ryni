import { createSignal, onSettled, Show } from 'solid-js';import { useNavigate } from '@solidjs/router';
import { pb } from '~/services/pocketbase';
import type { InstancePoint, SeriesPoint, Site } from '~/types';
import CopyButton from '~/components/ui/CopyButton';
import TimeSeries from '~/components/charts/TimeSeries';
import SiteLabels from '~/components/sites/SiteLabels';
import { siteLabels } from '~/utils/labels';

interface MiniStats {
  views: number;
  uniqueVisitors: number;
  series: SeriesPoint[];
}

interface MiniInstanceStats {
  activeInstances: number;
  totalInstances: number;
  series: InstancePoint[];
}

export default function SiteCard(props: { site: Site }) {
  const navigate = useNavigate();
  const [mini, setMini] = createSignal<MiniStats | null>(null);
  const [miniInstance, setMiniInstance] = createSignal<MiniInstanceStats | null>(null);

  const isInstance = () => props.site.kind === 'instance';

  onSettled(() => {
    const range = {
      from: new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString(),
      to: new Date().toISOString(),
    };
    const url = isInstance()
      ? `/api/ryni/sites/${props.site.id}/instance-stats`
      : `/api/ryni/sites/${props.site.id}/stats`;
    pb.send(url, { query: range })
      .then((r) => {
        if (isInstance()) setMiniInstance(r as unknown as MiniInstanceStats);
        else setMini(r as unknown as MiniStats);
      })
      .catch(() => {
        if (isInstance()) setMiniInstance(null);
        else setMini(null);
      });
  });

  const instancePoints = (): SeriesPoint[] =>
    (miniInstance()?.series ?? []).map((p) => ({
      date: p.date,
      views: p.activeInstances,
      uniqueVisitors: 0,
    }));

  return (
    <div
      onClick={() => navigate(`/sites/${props.site.id}`)}
      class="p-4 bg-surface rounded-radius-card shadow hover:shadow-md transition border border-border cursor-pointer"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="font-medium truncate">{props.site.name}</div>
          <div class="text-sm text-muted font-mono flex items-center gap-2">
            <span class="truncate">{props.site.tracking_id}</span>
            <Show when={isInstance()}>
              <span class="rounded-full px-2 py-0.5 text-xs bg-surface-2 text-muted">telemetry</span>
            </Show>
          </div>
        </div>
        <span onClick={(e) => e.stopPropagation()}>
          <CopyButton text={props.site.tracking_id} />
        </span>
      </div>

      <Show when={siteLabels(props.site).length > 0}>
        <div class="flex flex-wrap gap-1.5 mt-2">
          <SiteLabels labels={siteLabels(props.site)} />
        </div>
      </Show>

      <Show when={mini()}>
        <div class="mt-3 flex items-center justify-between gap-3">
          <div class="text-sm space-y-1 shrink-0">
            <div>
              <span class="font-semibold">{mini()!.views}</span>
              <span class="text-muted"> views</span>
            </div>
            <div>
              <span class="font-semibold">{mini()!.uniqueVisitors}</span>
              <span class="text-muted"> visitors</span>
            </div>
          </div>
          <div class="flex-1 min-w-0">
            <TimeSeries points={mini()!.series} compact />
          </div>
        </div>
      </Show>

      <Show when={miniInstance()}>
        <div class="mt-3 flex items-center justify-between gap-3">
          <div class="text-sm space-y-1 shrink-0">
            <div>
              <span class="font-semibold">{miniInstance()!.activeInstances}</span>
              <span class="text-muted"> running</span>
            </div>
            <div>
              <span class="font-semibold">{miniInstance()!.totalInstances}</span>
              <span class="text-muted"> total</span>
            </div>
          </div>
          <div class="flex-1 min-w-0">
            <TimeSeries points={instancePoints()} compact />
          </div>
        </div>
      </Show>
    </div>
  );
}
