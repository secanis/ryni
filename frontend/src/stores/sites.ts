import { createSignal } from 'solid-js';
import { pb } from '~/services/pocketbase';
import type { DisclosureMode, InstanceField, Site, SiteKind, SiteMembers, TrackingMode } from '~/types';

const [sites, setSites] = createSignal<Site[]>([]);
const [loading, setLoading] = createSignal(false);

async function load(): Promise<void> {
  setLoading(true);
  try {
    const list = await pb.collection('sites').getFullList({ sort: '-created' });
    setSites(list as unknown as Site[]);
  } finally {
    setLoading(false);
  }
}

async function create(data: {
  name: string;
  tracking_id: string;
  endpoint_slug: string;
  allowed_origins: string[];
  tracking_mode?: TrackingMode;
  disclosure_mode?: DisclosureMode;
  kind?: SiteKind;
  fields?: InstanceField[];
}): Promise<Site> {
  const rec = await pb.collection('sites').create({
    ...data,
    tracking_mode: data.tracking_mode ?? 'standard',
    disclosure_mode: data.disclosure_mode ?? 'none',
    kind: data.kind ?? 'pageview',
    created_by: pb.authStore.model?.id,
  });
  await load();
  return rec as unknown as Site;
}

async function get(id: string): Promise<Site> {
  return (await pb.collection('sites').getOne(id)) as unknown as Site;
}

async function update(
  id: string,
  data: {
    name: string;
    allowed_origins: string[];
    tracking_mode?: TrackingMode;
    disclosure_mode?: DisclosureMode;
    labels?: string[];
    fields?: InstanceField[];
  },
): Promise<Site> {
  const payload: {
    name: string;
    allowed_origins: string[];
    tracking_mode?: TrackingMode;
    disclosure_mode?: DisclosureMode;
    labels?: string[];
    fields?: InstanceField[];
  } = {
    name: data.name,
    allowed_origins: data.allowed_origins,
  };
  if (data.tracking_mode !== undefined) {
    payload.tracking_mode = data.tracking_mode;
  }
  if (data.disclosure_mode !== undefined) {
    payload.disclosure_mode = data.disclosure_mode;
  }
  // `[]` is meaningful here (all labels removed), so only `undefined` is
  // treated as "leave unchanged".
  if (data.labels !== undefined) {
    payload.labels = data.labels;
  }
  if (data.fields !== undefined) {
    payload.fields = data.fields;
  }
  const rec = await pb.collection('sites').update(id, payload);
  await load();
  return rec as unknown as Site;
}

// Resolve a site's managers/viewers to displayable members via the server
// route (the `users` collection is self-only to regular users, so the
// relations can't be expanded client-side).
async function getMembers(id: string): Promise<SiteMembers> {
  return (await pb.send(`/api/ryni/sites/${id}/members`, {})) as SiteMembers;
}

async function remove(id: string): Promise<void> {
  await pb.collection('sites').delete(id);
  setSites((prev) => prev.filter((s) => s.id !== id));
}

// Grant/revoke access by user id (the share dialog resolves email → id).
async function share(id: string, userId: string, role: 'viewer' | 'manager'): Promise<void> {
  const site = (await pb.collection('sites').getOne(id)) as unknown as Site;
  const field = role === 'manager' ? 'managers' : 'viewers';
  const existing = site[field] || [];
  const updated = existing.includes(userId) ? existing : [...existing, userId];
  await pb.collection('sites').update(id, { [field]: updated });
  await load();
}

export const sitesStore = { sites, loading, load, create, get, update, getMembers, remove, share };
