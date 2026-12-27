import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { ClientResponseError } from 'pocketbase';

const mock = vi.hoisted(() => ({
  collection: vi.fn(),
  update: vi.fn(),
  authWithPassword: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('~/services/pocketbase', () => ({
  pb: {
    authStore: { model: { id: 'user-1', email: 'user@example.com' } },
    collection: mock.collection,
  },
}));

vi.mock('~/stores/auth', () => ({
  auth: { signOut: mock.signOut },
}));

import ChangePasswordPanel from './ChangePasswordPanel';
import { takeLoginNotice } from '~/utils/loginNotice';

beforeEach(() => {
  sessionStorage.clear();
  mock.collection.mockReturnValue({
    update: mock.update,
    authWithPassword: mock.authWithPassword,
  });
});

afterEach(() => {
  document.body.innerHTML = '';
  sessionStorage.clear();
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
  input.dispatchEvent(new Event('input', { bubbles: true })); flush();
}

function fill(host: HTMLElement, current: string, next: string, confirm = next) {
  setValue(host, 'current-password', current);
  setValue(host, 'new-password', next);
  setValue(host, 'confirm-password', confirm);
}

function submit(host: HTMLElement) {
  host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); flush();
}

describe('ChangePasswordPanel', () => {
  it('changes the password of a regular user and refreshes the session', async () => {
    mock.update.mockResolvedValue({});
    mock.authWithPassword.mockResolvedValue({});
    const host = mount('users');

    fill(host, 'old-password', 'new-password');
    submit(host);

    await vi.waitFor(() => expect(host.textContent).toContain('Password changed.'));
    expect(mock.collection).toHaveBeenCalledWith('users');
    expect(mock.collection).not.toHaveBeenCalledWith('_superusers');
    expect(mock.update).toHaveBeenCalledWith('user-1', {
      oldPassword: 'old-password',
      password: 'new-password',
      passwordConfirm: 'new-password',
    });
    // PB invalidates the old token on a password change, so the panel signs in
    // again with the new password to keep the user signed in.
    expect(mock.authWithPassword).toHaveBeenCalledTimes(1);
    expect(mock.authWithPassword).toHaveBeenCalledWith('user@example.com', 'new-password');
    expect(mock.signOut).not.toHaveBeenCalled();
    expect(takeLoginNotice()).toBe('');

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
    expect(mock.authWithPassword).not.toHaveBeenCalled();
  });

  it('updates a superuser through _superusers, verifying the old and refreshing with the new password', async () => {
    mock.update.mockResolvedValue({});
    mock.authWithPassword.mockResolvedValue({});
    const host = mount('_superusers');

    fill(host, 'old-password', 'new-password');
    submit(host);

    await vi.waitFor(() => expect(host.textContent).toContain('Password changed.'));
    expect(mock.collection).toHaveBeenCalledWith('_superusers');
    expect(mock.collection).not.toHaveBeenCalledWith('users');
    expect(mock.authWithPassword).toHaveBeenNthCalledWith(1, 'user@example.com', 'old-password');
    expect(mock.authWithPassword).toHaveBeenNthCalledWith(2, 'user@example.com', 'new-password');
    expect(mock.update).toHaveBeenCalledWith('user-1', {
      oldPassword: 'old-password',
      password: 'new-password',
      passwordConfirm: 'new-password',
    });
    expect(mock.signOut).not.toHaveBeenCalled();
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

  it('signs the user out with a login notice when the session cannot be refreshed (MFA pending)', async () => {
    mock.update.mockResolvedValue({});
    mock.authWithPassword.mockRejectedValue(
      new ClientResponseError({
        status: 401,
        response: { message: 'MFA required.', mfaId: 'mfa-1' },
      }),
    );
    const host = mount('users');

    fill(host, 'old-password', 'new-password');
    submit(host);

    await vi.waitFor(() => expect(mock.signOut).toHaveBeenCalledTimes(1));
    expect(takeLoginNotice()).toBe('Password changed. Please sign in again.');
    // The password change itself succeeded — no error, and no claim that the
    // session is still usable.
    expect(host.textContent).not.toContain('Password changed.');
    expect(host.textContent).not.toContain('Failed to change password');
  });
});
