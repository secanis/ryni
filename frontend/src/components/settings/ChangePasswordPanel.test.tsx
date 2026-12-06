import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render } from 'solid-js/web';
import { ClientResponseError } from 'pocketbase';

const mock = vi.hoisted(() => ({
  collection: vi.fn(),
  update: vi.fn(),
  authWithPassword: vi.fn(),
}));

vi.mock('~/services/pocketbase', () => ({
  pb: {
    authStore: { model: { id: 'user-1', email: 'user@example.com' } },
    collection: mock.collection,
  },
}));

import ChangePasswordPanel from './ChangePasswordPanel';

beforeEach(() => {
  mock.collection.mockReturnValue({
    update: mock.update,
    authWithPassword: mock.authWithPassword,
  });
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

function mount(collection: 'users' | '_superusers') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  render(() => <ChangePasswordPanel collection={collection} />, host);
  return host;
}

function setValue(host: HTMLElement, id: string, value: string) {
  const input = host.querySelector(`#${id}`) as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function fill(host: HTMLElement, current: string, next: string, confirm = next) {
  setValue(host, 'current-password', current);
  setValue(host, 'new-password', next);
  setValue(host, 'confirm-password', confirm);
}

function submit(host: HTMLElement) {
  host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

describe('ChangePasswordPanel', () => {
  it('changes the password of a regular user through the users collection', async () => {
    mock.update.mockResolvedValue({});
    const host = mount('users');

    fill(host, 'old-password', 'new-password');
    submit(host);

    await vi.waitFor(() => expect(host.textContent).toContain('Password changed.'));
    expect(mock.collection).toHaveBeenCalledWith('users');
    expect(mock.collection).not.toHaveBeenCalledWith('_superusers');
    expect(mock.authWithPassword).not.toHaveBeenCalled();
    expect(mock.update).toHaveBeenCalledWith('user-1', {
      oldPassword: 'old-password',
      password: 'new-password',
      passwordConfirm: 'new-password',
    });

    // The form is cleared so the passwords do not linger in the inputs.
    expect((host.querySelector('#current-password') as HTMLInputElement).value).toBe('');
    expect((host.querySelector('#new-password') as HTMLInputElement).value).toBe('');
    expect((host.querySelector('#confirm-password') as HTMLInputElement).value).toBe('');
  });

  it('rejects a confirmation that does not match the new password', async () => {
    const host = mount('users');

    fill(host, 'old-password', 'new-password', 'other-password');
    submit(host);

    await vi.waitFor(() => expect(host.textContent).toContain('New passwords do not match'));
    expect(mock.update).not.toHaveBeenCalled();
  });

  it('rejects a new password shorter than the minimum', async () => {
    const host = mount('users');

    fill(host, 'old-password', 'short');
    submit(host);

    await vi.waitFor(() =>
      expect(host.textContent).toContain('New password must be at least 8 characters'),
    );
    expect(mock.update).not.toHaveBeenCalled();
  });

  it('shows a clear error when PocketBase rejects the current password', async () => {
    mock.update.mockRejectedValue(
      new ClientResponseError({
        status: 400,
        response: {
          message: 'Failed to update record.',
          data: {
            oldPassword: {
              code: 'validation_invalid_old_password',
              message: 'Missing or invalid old password.',
            },
          },
        },
      }),
    );
    const host = mount('users');

    fill(host, 'wrong-password', 'new-password');
    submit(host);

    await vi.waitFor(() => expect(host.textContent).toContain('Current password is incorrect.'));
    expect(host.textContent).not.toContain('Password changed.');
  });

  it('updates a superuser through the _superusers collection after verifying the current password', async () => {
    mock.update.mockResolvedValue({});
    mock.authWithPassword.mockResolvedValue({});
    const host = mount('_superusers');

    fill(host, 'old-password', 'new-password');
    submit(host);

    await vi.waitFor(() => expect(host.textContent).toContain('Password changed.'));
    expect(mock.authWithPassword).toHaveBeenCalledWith('user@example.com', 'old-password');
    expect(mock.collection).toHaveBeenCalledWith('_superusers');
    expect(mock.collection).not.toHaveBeenCalledWith('users');
    expect(mock.update).toHaveBeenCalledWith('user-1', {
      oldPassword: 'old-password',
      password: 'new-password',
      passwordConfirm: 'new-password',
    });
  });

  it('does not update a superuser when the current password is wrong', async () => {
    mock.authWithPassword.mockRejectedValue(
      new ClientResponseError({
        status: 400,
        response: { message: 'Failed to authenticate.' },
      }),
    );
    const host = mount('_superusers');

    fill(host, 'wrong-password', 'new-password');
    submit(host);

    await vi.waitFor(() => expect(host.textContent).toContain('Current password is incorrect.'));
    expect(mock.update).not.toHaveBeenCalled();
  });
});
