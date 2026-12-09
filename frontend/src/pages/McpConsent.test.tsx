import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest';
import { render } from 'solid-js/web';

const mock = vi.hoisted(() => ({
  fetch: vi.fn(),
  assign: vi.fn(),
}));

vi.mock('~/stores/auth', () => ({
  auth: {
    ready: () => true,
    isAuthenticated: () => true,
    isSuperuser: () => false,
    user: () => ({ email: 'user@example.com' }),
  },
}));

vi.mock('~/services/pocketbase', () => ({
  pb: { authStore: { token: 'pb-token' } },
}));

vi.mock('@solidjs/router', () => ({ Navigate: () => null }));

import McpConsent from './McpConsent';

const originalLocation = window.location;

const consentContext = {
  requestId: 'req-1',
  csrf: 'csrf-1',
  client: { name: 'opencode', uri: 'https://opencode.ai' },
  redirectHost: '127.0.0.1:37491',
  scopes: ['mcp:read'],
};

beforeAll(() => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: {
      ...originalLocation,
      pathname: '/mcp/consent',
      search: '?client_id=https%3A%2F%2Fopencode.ai%2Fclient.json',
      assign: mock.assign,
    },
  });
});

afterAll(() => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: originalLocation,
  });
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  render(() => <McpConsent />, host);
  return host;
}

function button(host: HTMLElement, label: string) {
  return [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
}

async function waitForButtons(host: HTMLElement) {
  await vi.waitFor(() => {
    expect(button(host, 'Allow')).toBeDefined();
    expect(button(host, 'Deny')).toBeDefined();
  });
}

describe('McpConsent', () => {
  it('navigates to the redirect URL returned by the confirm endpoint', async () => {
    mock.fetch
      .mockResolvedValueOnce(jsonResponse(consentContext))
      .mockResolvedValueOnce(jsonResponse({ redirect: 'http://127.0.0.1:37491/callback?code=abc' }));
    vi.stubGlobal('fetch', mock.fetch);

    const host = mount();
    await waitForButtons(host);
    button(host, 'Allow')?.click();

    await vi.waitFor(() => {
      expect(mock.assign).toHaveBeenCalledWith('http://127.0.0.1:37491/callback?code=abc');
    });
    expect(mock.fetch).toHaveBeenLastCalledWith(
      '/oauth/consent/confirm',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ request_id: 'req-1', csrf: 'csrf-1' }),
      }),
    );
  });

  it('navigates to the denial redirect URL when Deny is chosen', async () => {
    mock.fetch
      .mockResolvedValueOnce(jsonResponse(consentContext))
      .mockResolvedValueOnce(
        jsonResponse({ redirect: 'http://127.0.0.1:37491/callback?error=access_denied' }),
      );
    vi.stubGlobal('fetch', mock.fetch);

    const host = mount();
    await waitForButtons(host);
    button(host, 'Deny')?.click();

    await vi.waitFor(() => {
      expect(mock.assign).toHaveBeenCalledWith(
        'http://127.0.0.1:37491/callback?error=access_denied',
      );
    });
    expect(mock.fetch).toHaveBeenLastCalledWith('/oauth/consent/deny', expect.anything());
  });

  it('shows the server error and stays on the page when consent fails', async () => {
    mock.fetch
      .mockResolvedValueOnce(jsonResponse(consentContext))
      .mockResolvedValueOnce(
        jsonResponse(
          { error: 'invalid_request', message: 'consent session is invalid or expired' },
          403,
        ),
      );
    vi.stubGlobal('fetch', mock.fetch);

    const host = mount();
    await waitForButtons(host);
    button(host, 'Allow')?.click();

    await vi.waitFor(() => {
      expect(host.textContent).toContain('consent session is invalid or expired');
    });
    expect(mock.assign).not.toHaveBeenCalled();
    expect(button(host, 'Allow')?.disabled).toBe(false);
  });
});
