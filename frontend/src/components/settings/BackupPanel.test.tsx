import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';

const mock = vi.hoisted(() => ({ send: vi.fn(), postActivityEvent: vi.fn() }));

vi.mock('~/services/pocketbase', () => ({ pb: { send: mock.send, authStore: { token: 't' } } }));
vi.mock('~/services/activity', () => ({ postActivityEvent: mock.postActivityEvent }));

import BackupPanel from './BackupPanel';

// Number of GET /api/backups calls — one on mount, one after each create.
function listGetCount(): number {
  return mock.send.mock.calls.filter(
    ([url, init]) =>
      url === '/api/backups' && (init as { method?: string } | undefined)?.method === 'GET',
  ).length;
}

function clickCreate(host: HTMLElement) {
  const createButton = [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Create backup'),
  );
  expect(createButton).toBeDefined();
  createButton!.click();
}

beforeEach(() => {
  // The real service returns a Promise; returning undefined would make
  // `.catch()` throw synchronously and exercise a path that cannot happen.
  mock.postActivityEvent.mockResolvedValue({ id: 'e1' });
});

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

    clickCreate(host);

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

    // The audit emission must not disturb the flow: list refreshes afterwards.
    await vi.waitFor(() => expect(listGetCount()).toBe(2));
    expect(host.textContent).not.toContain('not a function');
  });

  it('keeps the backup flow working when the audit write fails', async () => {
    mock.send.mockResolvedValue([]);
    mock.postActivityEvent.mockRejectedValueOnce(new Error('audit down'));

    const host = document.createElement('div');
    document.body.appendChild(host);
    render(() => <BackupPanel />, host);

    await vi.waitFor(() => {
      expect(host.textContent).toContain('No backups yet.');
    });

    clickCreate(host);

    // The post-create refresh still runs and no audit error reaches the UI.
    await vi.waitFor(() => expect(listGetCount()).toBe(2));
    expect(mock.postActivityEvent).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain('audit down');
    expect(host.textContent).not.toContain('Backup failed');
  });

  it('emits no activity event when the backup itself fails', async () => {
    mock.send
      .mockResolvedValueOnce([]) // initial list on mount
      .mockRejectedValueOnce(new Error('create failed')); // POST /api/backups

    const host = document.createElement('div');
    document.body.appendChild(host);
    render(() => <BackupPanel />, host);

    await vi.waitFor(() => {
      expect(host.textContent).toContain('No backups yet.');
    });

    clickCreate(host);

    await vi.waitFor(() => {
      expect(host.textContent).toContain('create failed');
    });
    expect(mock.postActivityEvent).not.toHaveBeenCalled();
    // No refresh after a failed create: only the mount-time list call.
    expect(listGetCount()).toBe(1);
  });
});
