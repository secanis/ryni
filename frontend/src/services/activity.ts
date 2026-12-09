// Activity / audit log service.
//
// Reads go straight to the `audit_events` collection (immutable, read rules
// let a user see events for sites they can access). Writes go through
// `POST /api/ryni/activity`, which stamps the actor from the auth record and
// only accepts caller-owned actions (API keys, backups, `mcp.<tool>`).

import type { ListResult } from 'pocketbase';
import { pb } from '~/services/pocketbase';
import type { AuditEvent } from '~/types';

export interface ListEventsParams {
  page?: number;
  site?: string;
  source?: string;
  action?: string;
  actor?: string;
}

export interface PostActivityEventInput {
  action: string;
  source: 'dashboard' | 'mcp';
  site?: string;
  site_label?: string;
  target_id?: string;
  target_label?: string;
  changes?: Array<{ field: string; before: unknown; after: unknown }>;
  metadata?: Record<string, unknown>;
}

export async function listEvents(params: ListEventsParams): Promise<ListResult<AuditEvent>> {
  const parts = ['1=1'];
  if (params.site) parts.push(`site = "${params.site}"`);
  if (params.source) parts.push(`source = "${params.source}"`);
  if (params.actor) parts.push(`actor_id = "${params.actor}"`);
  if (params.action) parts.push(`action ~ "${params.action}"`);
  return pb.collection('audit_events').getList<AuditEvent>(params.page ?? 1, 50, {
    sort: '-created',
    filter: parts.join(' && '),
  });
}

export async function postActivityEvent(input: PostActivityEventInput): Promise<{ id: string }> {
  return pb.send<{ id: string }>('/api/ryni/activity', { method: 'POST', body: input });
}
