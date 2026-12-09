import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'solid-js/web';
import type { AuditEvent } from '~/types';

const state = vi.hoisted(() => ({ superuser: false, events: [] as AuditEvent[] }));

vi.mock('~/services/activity', () => ({
  listEvents: vi.fn(async () => ({ items: state.events, totalItems: state.events.length })),
  postActivityEvent: vi.fn(),
}));
vi.mock('~/stores/sites', () => ({
  sitesStore: { load: vi.fn(), sites: () => [], loading: () => false },
}));
vi.mock('~/stores/auth', () => ({
  auth: { isSuperuser: () => state.superuser, isAuthenticated: () => true },
}));

import Activity from './Activity';

const event = {
  id: 'e1', created: '2026-12-09T11:57:00Z', actor_id: 'u1', actor_label: 'matthias@example.com',
  source: 'mcp', action: 'site.updated', site: 's1', site_label: 'ryni.ch',
  target_id: 's1', target_label: 'ryni.ch',
  changes: [{ field: 'tracking_mode', before: 'standard', after: 'minimal' }], metadata: { tool: 'sites_update' },
};

afterEach(() => { document.body.innerHTML = ''; state.events = []; state.superuser = false; });

describe('Activity page', () => {
  it('renders MCP changes with actor, target and source', async () => {
    state.events = [event];
    const host = document.createElement('div');
    document.body.appendChild(host);
    render(() => <Activity />, host);
    await vi.waitFor(() => { expect(host.textContent).toContain('matthias@example.com'); });
    expect(host.textContent).toContain('ryni.ch');
    expect(host.textContent).toContain('MCP');
  });

  it('shows the empty state and hides the actor filter for non-admins', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    render(() => <Activity />, host);
    await vi.waitFor(() => { expect(host.textContent).toContain('No activity yet'); });
    expect(host.textContent).not.toContain('Actor');
  });

  it('shows the actor filter for admins', async () => {
    state.superuser = true;
    const host = document.createElement('div');
    document.body.appendChild(host);
    render(() => <Activity />, host);
    await vi.waitFor(() => { expect(host.textContent).toContain('Actor'); });
  });
});
