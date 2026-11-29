import { describe, it, expect, afterEach } from 'vitest';
import { render } from 'solid-js/web';
import InstanceTable from './InstanceTable';
import type { InstanceRow } from '~/types';

function mount(rows: InstanceRow[]) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  render(() => <InstanceTable rows={rows} />, host);
  return host;
}

const base: InstanceRow = {
  instance_id: 'inst-aaaaaaaa',
  version: '1.2.3',
  active_users: 7,
  deployment: 'docker',
  extras: {},
  last_seen: '2026-11-29T10:00:00.000Z',
  first_seen: '2026-11-01T10:00:00.000Z',
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('InstanceTable', () => {
  it('renders one row per instance with version and users', () => {
    const host = mount([base, { ...base, instance_id: 'inst-bbbbbbbb', active_users: 2 }]);
    const rows = host.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(host.textContent).toContain('inst-aaaaaaaa');
    expect(host.textContent).toContain('1.2.3');
    expect(host.textContent).toContain('7');
  });

  it('shows a dash for a missing version and an empty hint without rows', () => {
    const host = mount([{ ...base, version: '' }]);
    expect(host.textContent).toContain('—');

    const empty = mount([]);
    expect(empty.textContent).toContain('No instances have reported yet');
  });
});
