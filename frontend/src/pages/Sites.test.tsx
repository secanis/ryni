import { describe, it, expect, afterEach, vi } from 'vitest';
import { render } from 'solid-js/web';
import type { Site } from '~/types';

const pageviewSite: Site = {
  id: 's1',
  name: 'Website',
  tracking_id: 'web12345',
  allowed_origins: [],
  endpoint_slug: 'web12345',
  created_by: 'u1',
  managers: [],
  viewers: [],
  created: '',
  updated: '',
  kind: 'pageview',
};

const instanceSite: Site = {
  ...pageviewSite,
  id: 's2',
  name: 'STJORNA',
  tracking_id: 'app12345',
  endpoint_slug: 'app12345',
  kind: 'instance',
};

vi.mock('~/stores/sites', () => ({
  sitesStore: {
    load: vi.fn(),
    loading: () => false,
    sites: () => [pageviewSite, instanceSite],
    create: vi.fn(),
  },
}));

vi.mock('@solidjs/router', () => ({
  useNavigate: () => () => {},
  useSearchParams: () => [{ kind: 'instance' }],
}));

import Sites from './Sites';
import SiteNew from './SiteNew';

function mount(component: () => unknown) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  render(component as never, host);
  return host;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Sites page', () => {
  it('lists pageview sites above the instance telemetry section', () => {
    const host = mount(() => <Sites />);
    const text = host.textContent || '';
    expect(text.indexOf('Sites')).toBeLessThan(text.indexOf('Instance telemetry'));
    expect(text).toContain('Website');
    expect(text).toContain('STJORNA');
  });
});

describe('SiteNew page', () => {
  it('hides allowed origins for an instance site', () => {
    const host = mount(() => <SiteNew />);
    expect(host.textContent).toContain('Add instance');
    expect(host.textContent).not.toContain('Allowed origins');
  });
});
