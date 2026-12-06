// One-shot notice shown on the login page after an action ended the session
// (e.g. PocketBase invalidating the token after a password change). Stored in
// sessionStorage so it survives the redirect and is scoped to this tab.
const KEY = 'ryni.loginNotice';

export function setLoginNotice(message: string): void {
  try {
    sessionStorage.setItem(KEY, message);
  } catch {
    /* storage unavailable — the redirect to /login still works */
  }
}

/** Reads and clears the pending notice, if any. */
export function takeLoginNotice(): string {
  try {
    const message = sessionStorage.getItem(KEY) ?? '';
    if (message) sessionStorage.removeItem(KEY);
    return message;
  } catch {
    return '';
  }
}
