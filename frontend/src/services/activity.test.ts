import { describe, it, expect, vi } from 'vitest';

const { getList, send } = vi.hoisted(() => ({
  getList: vi.fn(async () => ({ items: [], totalItems: 0, page: 1, perPage: 50, totalPages: 0 })),
  send: vi.fn(async () => ({ id: 'evt1' })),
}));
vi.mock('~/services/pocketbase', () => ({ pb: { collection: () => ({ getList }), send } }));

import { listEvents, postActivityEvent } from './activity';

describe('activity service', () => {
  it('sorts newest first, paginates and filters by site and source', async () => {
    await listEvents({ page: 2, site: 'site1', source: 'mcp' });
    expect(getList).toHaveBeenCalledWith(
      2,
      50,
      expect.objectContaining({
        sort: '-created',
        filter: expect.stringContaining('site = "site1"'),
      }),
    );
    const options = getList.mock.calls[0][2] as { filter: string };
    expect(options.filter).toContain('source = "mcp"');
  });

  it('defaults to page 1 and no filters beyond a tautology', async () => {
    await listEvents({});
    expect(getList).toHaveBeenLastCalledWith(1, 50, { sort: '-created', filter: '1=1' });
  });

  it('filters by actor and action substring', async () => {
    await listEvents({ actor: 'u1', action: 'site.' });
    const options = getList.mock.calls.at(-1)![2] as { filter: string };
    expect(options.filter).toContain('actor_id = "u1"');
    expect(options.filter).toContain('action ~ "site."');
  });

  it('posts a client-reported event to the activity route', async () => {
    await postActivityEvent({ action: 'apikey.created', source: 'dashboard', site: 'site1', target_id: 'k1' });
    expect(send).toHaveBeenCalledWith('/api/ryni/activity', {
      method: 'POST',
      body: { action: 'apikey.created', source: 'dashboard', site: 'site1', target_id: 'k1' },
    });
  });
});
