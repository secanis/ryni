import { createSignal } from 'solid-js';
import { pb } from '~/services/pocketbase';
import type { InstanceStats } from '~/types';

const [stats, setStats] = createSignal<InstanceStats | null>(null);
const [loading, setLoading] = createSignal(false);

async function load(
  siteId: string,
  range: { from: string; to: string },
  windowHours = 24,
): Promise<void> {
  setLoading(true);
  try {
    const res = await pb.send(`/api/ryni/sites/${siteId}/instance-stats`, {
      query: { ...range, window: String(windowHours) },
    });
    setStats(res as unknown as InstanceStats);
  } finally {
    setLoading(false);
  }
}

export const instanceStatsStore = { stats, loading, load };
