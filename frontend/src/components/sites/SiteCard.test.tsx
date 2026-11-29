import { describe, it, expect, afterEach, vi } from 'vitest';
import { render } from 'solid-js/web';

vi.mock('~/services/pocketbase', () => ({
  pb: { send: vi.fn(() => Promise.reject(new Error('offline'))) },
}));

vi.mock('@solidjs/router', () => ({
  useNavigate: () => () => {},
}));

import SiteCard from './SiteCard';
import { pb } from '~/services/pocketbase';
import type { Site } from '~/types';

const site: Site = {
  id: 's1',
  name: 'My Site',
  tracking_id: 'abc123',
  allowed_origins: ['https://example.com'],
  endpoint_slug: 'abc123',
  created_by: 'u1',
  managers: [],
  viewers: [],
  created: '',
  updated: '',
};

function mount(props: Partial<Site>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  render(() => <SiteCard site={{ ...site, ...props }} />, host);
  return host;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('SiteCard', () => {
  it('renders the site labels', () => {
    const host = mount({ labels: ['production', 'acme'] });
    expect(host.textContent).toContain('production');
    expect(host.textContent).toContain('acme');
  });

  it('renders no label pills for a site without labels', () => {
    const host = mount({ labels: undefined });
    expect(host.querySelectorAll('span.rounded-full')).toHaveLength(0);
  });

  it('marks an instance site and loads instance stats', async () => {
    const send = vi.mocked(pb.send);
    send.mockResolvedValueOnce({
      activeInstances: 2,
      totalInstances: 5,
      windowHours: 24,
      instances: [],
      versions: [],
      deployments: [],
      fields: [],
      series: [{ date: '2026-11-28', activeInstances: 2, instanceHours: 4 }],
    } as never);

    const host = mount({ kind: 'instance' });
    await new Promise((r) => setTimeout(r, 0));

    expect(send).toHaveBeenCalledWith(expect.stringContaining('/instance-stats'), expect.anything());
    expect(send).not.toHaveBeenCalledWith(expect.stringContaining('/stats'), expect.anything());
    expect(host.textContent).toContain('telemetry');
    expect(host.textContent).toContain('2');
  });
});
