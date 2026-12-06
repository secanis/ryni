import type { Database } from './db.js';
import { AuthError } from './errors.js';
import { SecretBox } from './crypto.js';
import { PbClient } from './pb.js';

interface StoredToken {
  user_id: string;
  token_enc: string;
}

function jwtExpiry(token: string): number | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { exp?: number };
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
}

export class PbSession {
  private readonly box: SecretBox;

  constructor(
    private readonly db: Database,
    private readonly pb: PbClient,
    secretKey: Buffer,
    private readonly refreshWindowSeconds = 24 * 60 * 60,
  ) {
    this.box = new SecretBox(secretKey);
  }

  async validateAndStore(rawToken: string): Promise<{ userId: string; token: string }> {
    const auth = await this.pb.authRefresh(rawToken);
    if (auth.record.collectionName && auth.record.collectionName !== 'users') {
      throw new AuthError('superuser accounts cannot use MCP');
    }
    this.store(auth.record.id, auth.token);
    return { userId: auth.record.id, token: auth.token };
  }

  async passwordLogin(identity: string, password: string): Promise<{ userId: string; token: string }> {
    try {
      const auth = await this.pb.authWithPassword(identity, password);
      if (auth.record.collectionName && auth.record.collectionName !== 'users') {
        throw new AuthError('superuser accounts cannot use MCP');
      }
      this.store(auth.record.id, auth.token);
      return { userId: auth.record.id, token: auth.token };
    } catch (error) {
      throw new AuthError('invalid email or password');
    }
  }

  store(userId: string, token: string): void {
    this.db
      .prepare(
        `INSERT INTO pb_tokens (user_id, token_enc, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET token_enc = excluded.token_enc, updated_at = excluded.updated_at`,
      )
      .run(userId, this.box.encrypt(token, `pb:${userId}`), new Date().toISOString());
  }

  async token(userId: string): Promise<string> {
    const row = this.db.prepare('SELECT user_id, token_enc FROM pb_tokens WHERE user_id = ?').get(userId) as
      | StoredToken
      | undefined;
    if (!row) throw new AuthError('no PocketBase session; sign in again');
    let token: string;
    try {
      token = this.box.decrypt(row.token_enc, `pb:${userId}`);
    } catch {
      this.clear(userId);
      throw new AuthError('stored PocketBase session is unreadable; sign in again');
    }
    const exp = jwtExpiry(token);
    if (exp !== null && exp - Date.now() / 1000 < this.refreshWindowSeconds) {
      return this.refresh(userId, token);
    }
    return token;
  }

  async forceRefresh(userId: string): Promise<string> {
    const row = this.db.prepare('SELECT token_enc FROM pb_tokens WHERE user_id = ?').get(userId) as
      | { token_enc: string }
      | undefined;
    if (!row) throw new AuthError('no PocketBase session; sign in again');
    try {
      return await this.refresh(userId, this.box.decrypt(row.token_enc, `pb:${userId}`));
    } catch {
      this.clear(userId);
      throw new AuthError('PocketBase session expired; sign in again');
    }
  }

  clear(userId: string): void {
    this.db.prepare('DELETE FROM pb_tokens WHERE user_id = ?').run(userId);
  }

  private async refresh(userId: string, token: string): Promise<string> {
    const auth = await this.pb.authRefresh(token);
    if (auth.record.collectionName && auth.record.collectionName !== 'users') {
      this.clear(userId);
      throw new AuthError('superuser accounts cannot use MCP');
    }
    this.store(auth.record.id, auth.token);
    return auth.token;
  }

  async request<T = unknown>(userId: string, path: string, init: RequestInit = {}): Promise<T> {
    let token = await this.token(userId);
    try {
      return await this.pb.request<T>(token, path, init);
    } catch (error) {
      if (error && typeof error === 'object' && 'status' in error && (error as { status: number }).status === 401) {
        token = await this.forceRefresh(userId);
        return await this.pb.request<T>(token, path, init);
      }
      throw error;
    }
  }
}
