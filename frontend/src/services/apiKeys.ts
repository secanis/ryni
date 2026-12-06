import { pb } from '~/services/pocketbase';

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  siteIds: string[] | null;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreateApiKeyInput {
  name: string;
  scopes: string[];
  siteIds?: string[] | null;
  expiresInDays?: number | null;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = pb.authStore.token;
  if (!token) throw new Error('sign in required');
  const response = await fetch(path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 404 || response.status === 502 || response.status === 503) {
      throw new Error('MCP API keys are not available on this instance');
    }
    throw new Error(body?.message || `request failed (${response.status})`);
  }
  return body as T;
}

export async function listApiKeys(): Promise<ApiKey[]> {
  const result = await request<{ keys: ApiKey[] }>('/oauth/keys');
  return result.keys;
}

export async function createApiKey(input: CreateApiKeyInput): Promise<{ key: string; apiKey: ApiKey }> {
  return request('/oauth/keys', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function revokeApiKey(id: string): Promise<boolean> {
  const result = await request<{ revoked: boolean }>(`/oauth/keys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  return result.revoked;
}
