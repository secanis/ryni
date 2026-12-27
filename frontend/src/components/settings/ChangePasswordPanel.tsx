import { createSignal, Show } from 'solid-js';
import { ClientResponseError } from 'pocketbase';
import { KeyRound } from '@lucide/solid';
import { auth } from '~/stores/auth';
import { pb } from '~/services/pocketbase';
import { MIN_PASSWORD_LENGTH } from '~/utils/password';
import { setLoginNotice } from '~/utils/loginNotice';
import { pbErrorMessage } from '~/utils/pbError';

type AuthCollection = 'users' | '_superusers';

interface Props {
  /** Auth collection of the signed-in account (`users` or `_superusers`). */
  collection: AuthCollection;
}

const field = 'w-full border border-border rounded-radius-sm px-3 py-2 bg-surface dark:bg-surface-2';

// A wrong current password comes back as a 400 from PocketBase: a
// `oldPassword` field error for regular users, a failed re-auth for
// superusers. Map both to one message. It only talks about the signed-in
// account, so it reveals nothing about other accounts.
function changeErrorMessage(err: unknown): string {
  if (err instanceof ClientResponseError && err.status === 400) {
    const data = err.response?.data as Record<string, unknown> | undefined;
    const message = typeof err.response?.message === 'string' ? err.response.message : '';
    if (data?.oldPassword || /old password|authenticate|credential/i.test(message)) {
      return 'Current password is incorrect.';
    }
  }
  return pbErrorMessage(err, 'Failed to change password');
}

// PocketBase rotates the record's token key whenever the password changes, so
// the token in `pb.authStore` dies with the update. This signs the account in
// again (with the new password) to return a fresh token and keep the user
// signed in.
//
// Returns `false` when the password was accepted but PocketBase requires a
// second factor before issuing a token (MFA-enabled collection). The same call
// doubles as the superuser old-password check: PB grants superusers "manage
// access" on their own record and skips the `oldPassword` validation, so their
// current password has to be verified explicitly before the update.
async function authenticate(
  collection: AuthCollection,
  email: string,
  password: string,
): Promise<boolean> {
  try {
    await pb.collection(collection).authWithPassword(email, password);
    return true;
  } catch (err) {
    const mfaId = err instanceof ClientResponseError ? err.response?.mfaId : undefined;
    if (mfaId) return false;
    throw err;
  }
}

// Change-password form for the signed-in account. The Settings page passes
// `_superusers` for the global admin and `users` for everyone else, so both
// account types share this one implementation.
export default function ChangePasswordPanel(props: Props) {
  const [currentPassword, setCurrentPassword] = createSignal('');
  const [newPassword, setNewPassword] = createSignal('');
  const [confirmPassword, setConfirmPassword] = createSignal('');
  const [error, setError] = createSignal('');
  const [message, setMessage] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  async function onSubmit(e: Event) {
    e.preventDefault();
    setError('');
    setMessage('');

    const record = pb.authStore.model;
    if (!record) {
      setError('You are not signed in.');
      return;
    }
    if (!currentPassword()) {
      setError('Enter your current password');
      return;
    }
    if (!newPassword()) {
      setError('Enter a new password');
      return;
    }
    if (newPassword().length < MIN_PASSWORD_LENGTH) {
      setError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters`);
      return;
    }
    if (newPassword() !== confirmPassword()) {
      setError('New passwords do not match');
      return;
    }

    setBusy(true);
    try {
      const current = currentPassword();
      const next = newPassword();
      if (props.collection === '_superusers') {
        // Verified, not signed in: PB does not check `oldPassword` for
        // superusers updating their own record. An MFA-enabled account still
        // has its (still valid) session here, so the result does not matter.
        await authenticate('_superusers', record.email, current);
      }
      await pb.collection(props.collection).update(record.id, {
        oldPassword: current,
        password: next,
        passwordConfirm: next,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');

      // The old token is dead at this point. Try to swap in a fresh one; if
      // that is impossible (network failure, or an MFA-enabled account that
      // needs a second factor) the password still DID change, so end in a
      // clean signed-out state instead of a misleading error.
      let signedIn = false;
      try {
        signedIn = await authenticate(props.collection, record.email, next);
      } catch {
        signedIn = false;
      }

      if (signedIn) {
        setMessage('Password changed.');
      } else {
        setLoginNotice('Password changed. Please sign in again.');
        // The auth store change makes RequireAuth route to /login; no manual
        // redirect needed here.
        auth.signOut();
      }
    } catch (err) {
      setError(changeErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class="space-y-6 max-w-2xl">
      <div>
        <h2 class="font-medium flex items-center gap-2">
          <KeyRound size={18} /> Change password
        </h2>
        <p class="mt-1 text-sm text-muted">
          Change the password you use to sign in to this instance.
          <Show when={props.collection === 'users'}>
            {' '}
            If you sign in through SSO, your password is managed by your identity
            provider — changing it here only affects local sign-in.
          </Show>
        </p>
      </div>

      <Show when={error()}>
        <p class="text-danger text-sm" role="alert">
          {error()}
        </p>
      </Show>
      <Show when={message()}>
        <p class="text-accent text-sm" role="status">
          {message()}
        </p>
      </Show>

      <form
        onSubmit={onSubmit}
        class="space-y-4 rounded-radius-card border border-border bg-surface p-4"
      >
        <div>
          <label for="current-password" class="block text-sm mb-1">
            Current password
          </label>
          <input
            id="current-password"
            type="password"
            autocomplete="current-password"
            value={currentPassword()}
            onInput={(e) => setCurrentPassword(e.currentTarget.value)}
            class={field}
            required
          />
        </div>

        <div>
          <label for="new-password" class="block text-sm mb-1">
            New password
          </label>
          <input
            id="new-password"
            type="password"
            autocomplete="new-password"
            minlength={MIN_PASSWORD_LENGTH}
            value={newPassword()}
            onInput={(e) => setNewPassword(e.currentTarget.value)}
            class={field}
            required
          />
          <p class="mt-1 text-xs text-muted">At least {MIN_PASSWORD_LENGTH} characters.</p>
        </div>

        <div>
          <label for="confirm-password" class="block text-sm mb-1">
            Confirm new password
          </label>
          <input
            id="confirm-password"
            type="password"
            autocomplete="new-password"
            minlength={MIN_PASSWORD_LENGTH}
            value={confirmPassword()}
            onInput={(e) => setConfirmPassword(e.currentTarget.value)}
            class={field}
            required
          />
        </div>

        <button
          type="submit"
          disabled={busy()}
          class="bg-accent text-accent-fg rounded-radius-sm px-4 py-2 disabled:opacity-50"
        >
          {busy() ? 'Changing…' : 'Change password'}
        </button>
      </form>
    </section>
  );
}
