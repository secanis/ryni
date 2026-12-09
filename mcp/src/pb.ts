export class PbError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown = null,
  ) {
    super(message);
    this.name = 'PbError';
  }
}

interface PbAuthResponse {
  token: string;
  record: {
    id: string;
    collectionName?: string;
    email?: string;
    name?: string;
  };
}

export class PbClient {
  constructor(private readonly baseUrl: string) {}

  async health(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/api/health`, {
        signal: AbortSignal.timeout(5000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  // PocketBase's auth-refresh reads the token from the Authorization header,
  // not from the JSON body.
  async authRefresh(token: string): Promise<PbAuthResponse> {
    const res = await fetch(`${this.baseUrl}/api/collections/users/auth-refresh`, {
      method: 'POST',
      headers: { Authorization: token },
      signal: AbortSignal.timeout(15000),
    });
    return this.parse<PbAuthResponse>(res);
  }

  async authWithPassword(identity: string, password: string): Promise<PbAuthResponse> {
    return this.authRequest('/api/collections/users/auth-with-password', { identity, password });
  }

  async request<T = unknown>(token: string, path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: token,
        // Lets PocketBase's activity hook attribute the change to the MCP.
        'X-Ryni-Source': 'mcp',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
      signal: AbortSignal.timeout(30000),
    });
    return this.parse<T>(res);
  }

  private async authRequest(path: string, body: Record<string, string>): Promise<PbAuthResponse> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    return this.parse<PbAuthResponse>(res);
  }

  private async parse<T>(res: Response): Promise<T> {
    const text = await res.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    if (!res.ok) {
      const message =
        body && typeof body === 'object' && 'message' in body
          ? String((body as { message: unknown }).message)
          : `PocketBase request failed (${res.status})`;
      throw new PbError(message, res.status, body);
    }
    return body as T;
  }
}
