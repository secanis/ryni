import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'solid-js/web';

const mock = vi.hoisted(() => ({
  getList: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  send: vi.fn(),
}));

vi.mock('~/services/pocketbase', () => ({
  pb: {
    collection: () => ({
      getList: mock.getList,
      update: mock.update,
      create: mock.create,
    }),
    send: mock.send,
  },
}));

import TelemetryPanel from './TelemetryPanel';

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  render(() => <TelemetryPanel />, host);
  return host;
}

function toggle(host: HTMLElement): HTMLInputElement {
  return host.querySelector('input[type="checkbox"]') as HTMLInputElement;
}

function setChecked(input: HTMLInputElement, checked: boolean) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
  setter?.call(input, checked);
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

const row = {
  id: 'settings-1',
  telemetry_disabled: false,
  telemetry_instance_id: '0123456789abcdef0123456789abcdef',
  telemetry_last_ping: '2026-12-27 04:17:00.000Z',
};

describe('TelemetryPanel', () => {
  it('loads the telemetry opt-out state and instance id', async () => {
    mock.getList.mockResolvedValue({ items: [row] });
    const host = mount();

    await vi.waitFor(() => expect(host.textContent).toContain(row.telemetry_instance_id));
    expect(toggle(host).checked).toBe(true);
    expect(host.textContent).toContain('Last ping');
  });

  it('writes the inverted telemetry_disabled value when toggled off', async () => {
    mock.getList.mockResolvedValue({ items: [row] });
    mock.update.mockResolvedValue({ ...row, telemetry_disabled: true });
    const host = mount();
    await vi.waitFor(() => expect(toggle(host).disabled).toBe(false));

    setChecked(toggle(host), false);

    await vi.waitFor(() =>
      expect(mock.update).toHaveBeenCalledWith('settings-1', { telemetry_disabled: true }),
    );
  });

  it('creates the settings row when none exists yet', async () => {
    mock.getList.mockResolvedValue({ items: [] });
    mock.create.mockResolvedValue({ ...row, id: 'settings-new', telemetry_disabled: true });
    const host = mount();
    await vi.waitFor(() => expect(toggle(host).disabled).toBe(false));

    setChecked(toggle(host), false);

    await vi.waitFor(() =>
      expect(mock.create).toHaveBeenCalledWith({ telemetry_disabled: true }),
    );
  });

  it('rotating the instance id re-enables telemetry and sends a forced ping', async () => {
    mock.getList.mockResolvedValue({ items: [row] });
    mock.update.mockResolvedValue({ ...row });
    mock.send.mockResolvedValue({ ok: true, statusCode: 204 });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const host = mount();
    await vi.waitFor(() => expect(host.textContent).toContain(row.telemetry_instance_id));

    const rotate = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Rotate instance ID'),
    );
    rotate?.click();

    await vi.waitFor(() => {
      const call = mock.update.mock.calls.find((c) => c[1]?.telemetry_instance_id);
      expect(call?.[0]).toBe('settings-1');
      expect(call?.[1].telemetry_instance_id).toMatch(/^[0-9a-f]{32}$/);
      expect(call?.[1].telemetry_instance_id).not.toBe(row.telemetry_instance_id);
      expect(call?.[1].telemetry_last_ping).toBe('');
      expect(call?.[1].telemetry_disabled).toBe(false);
    });
    expect(mock.send).toHaveBeenCalledWith('/api/ryni/telemetry/ping', {
      method: 'POST',
      body: { force: true },
    });
    await vi.waitFor(() => expect(host.textContent).toContain('Instance ID rotated.'));
  });
});
