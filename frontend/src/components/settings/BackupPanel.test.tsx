import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'solid-js/web';

const mock = vi.hoisted(() => ({ send: vi.fn(), postActivityEvent: vi.fn() }));

vi.mock('~/services/pocketbase', () => ({ pb: { send: mock.send, authStore: { token: 't' } } }));
vi.mock('~/services/activity', () => ({ postActivityEvent: mock.postActivityEvent }));

import BackupPanel from './BackupPanel';

afterEach(() => {
  document.body.innerHTML = '';
  mock.send.mockReset();
  mock.postActivityEvent.mockReset();
});

describe('BackupPanel', () => {
  it('lists each backup with download, restore and delete actions', async () => {
    mock.send.mockResolvedValueOnce([
      { key: 'ryni_2026-11-18.zip', size: 2048, modified: '2026-11-18' },
    ]);

    const host = document.createElement('div');
    document.body.appendChild(host);
    render(() => <BackupPanel />, host);

    await vi.waitFor(() => {
      expect(host.textContent).toContain('ryni_2026-11-18.zip');
    });

    const labels = [...host.querySelectorAll('button[aria-label]')].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(labels).toContain('Download ryni_2026-11-18.zip');
    expect(labels).toContain('Restore ryni_2026-11-18.zip');
    expect(labels).toContain('Delete ryni_2026-11-18.zip');

    // Restore is destructive — the warning is always shown.
    expect(host.textContent).toContain('replaces the current database');
  });

  it('records a backup creation in the activity feed', async () => {
    mock.send.mockResolvedValue([]);

    const host = document.createElement('div');
    document.body.appendChild(host);
    render(() => <BackupPanel />, host);

    await vi.waitFor(() => {
      expect(host.textContent).toContain('No backups yet.');
    });

    const createButton = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Create backup'),
    );
    expect(createButton).toBeDefined();
    createButton!.click();

    await vi.waitFor(() => {
      expect(mock.postActivityEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'backup.created', source: 'dashboard' }),
      );
    });

    // The name must be computed once and reused for the API call and the event.
    const eventInput = mock.postActivityEvent.mock.calls[0]?.[0] as { target_label: string };
    expect(eventInput.target_label).toMatch(/^ryni_.+\.zip$/);
    const createPost = mock.send.mock.calls.find(
      ([url, init]) =>
        url === '/api/backups' &&
        (init as { method?: string } | undefined)?.method === 'POST',
    );
    expect(createPost?.[1]).toMatchObject({ body: { name: eventInput.target_label } });
  });
});
