import type {
  AccessToken,
  AuthorizationCode,
  ClientIdMetadataDocument,
  OAuthServerModel,
  RefreshToken,
} from 'mcp-oauth-server';
import type { OAuthClientInformationFull, OAuthClientMetadata } from 'mcp-oauth-server';
import type { Database } from './db.js';
import { hashToken, SecretBox } from './crypto.js';

type ClientRecord = OAuthClientInformationFull;

function nowIso(): string {
  return new Date().toISOString();
}

export class SqliteOAuthModel implements OAuthServerModel {
  private readonly box: SecretBox;

  constructor(
    private readonly db: Database,
    secretKey: Buffer,
  ) {
    this.box = new SecretBox(secretKey);
  }

  getClient(clientId: string): ClientRecord | undefined {
    const row = this.db.prepare('SELECT data FROM oauth_clients WHERE client_id = ?').get(clientId) as
      | { data: string }
      | undefined;
    if (!row) return undefined;
    const client = JSON.parse(row.data) as ClientRecord;
    if (client.client_secret?.startsWith('v1:')) {
      client.client_secret = this.box.decrypt(client.client_secret, `client:${clientId}`);
    }
    return client;
  }

  registerClient(client: OAuthClientMetadata): Promise<ClientRecord> {
    const full = client as ClientRecord;
    const stored = { ...full };
    if (stored.client_secret) {
      stored.client_secret = this.box.encrypt(stored.client_secret, `client:${full.client_id}`);
    }
    this.db
      .prepare('INSERT OR REPLACE INTO oauth_clients (client_id, data, created_at) VALUES (?, ?, ?)')
      .run(full.client_id, JSON.stringify(stored), nowIso());
    return Promise.resolve(full);
  }

  saveAuthorizationCode(code: AuthorizationCode): Promise<void> {
    const { authorizationCode, ...data } = code;
    this.db
      .prepare('INSERT INTO oauth_codes (code_hash, client_id, user_id, data, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(hashToken(authorizationCode), code.clientId, code.userId, JSON.stringify(data), code.expiresAt.toISOString());
    return Promise.resolve();
  }

  consumeAuthorizationCode(code: string, clientId: string): Promise<AuthorizationCode | undefined> {
      const row = this.db
        .prepare('DELETE FROM oauth_codes WHERE code_hash = ? AND client_id = ? RETURNING data')
        .get(hashToken(code), clientId) as { data: string } | undefined;
      if (!row) return Promise.resolve(undefined);
      const data = JSON.parse(row.data) as Omit<AuthorizationCode, 'authorizationCode' | 'expiresAt'> & {
        expiresAt: string;
      };
      return Promise.resolve({ ...data, authorizationCode: code, expiresAt: new Date(data.expiresAt) });
  }

  revokeAuthorizationCode(code: string): Promise<void> {
    this.db.prepare('DELETE FROM oauth_codes WHERE code_hash = ?').run(hashToken(code));
    return Promise.resolve();
  }

  saveAccessToken(token: AccessToken): Promise<void> {
    this.storeToken('access', token);
    return Promise.resolve();
  }

  getAccessToken(token: string): Promise<AccessToken | undefined> {
    return Promise.resolve(this.getToken('access', token));
  }

  revokeAccessToken(token: string, clientId: string): Promise<AccessToken | undefined> {
    const row = this.db
      .prepare('DELETE FROM oauth_tokens WHERE token_hash = ? AND client_id = ? AND kind = ? RETURNING data')
      .get(hashToken(token), clientId, 'access') as { data: string } | undefined;
    return Promise.resolve(
      row
        ? ({
            ...JSON.parse(row.data),
            token,
            expiresAt: new Date(JSON.parse(row.data).expiresAt),
          } as AccessToken)
        : undefined,
    );
  }

  saveRefreshToken(token: RefreshToken): Promise<void> {
    this.storeToken('refresh', token);
    return Promise.resolve();
  }

  consumeRefreshToken(token: string, clientId: string): Promise<RefreshToken | undefined> {
    const row = this.db
      .prepare('DELETE FROM oauth_tokens WHERE token_hash = ? AND client_id = ? AND kind = ? RETURNING data')
      .get(hashToken(token), clientId, 'refresh') as { data: string } | undefined;
    return Promise.resolve(
      row
        ? ({
            ...JSON.parse(row.data),
            token,
            expiresAt: new Date(JSON.parse(row.data).expiresAt),
          } as RefreshToken)
        : undefined,
    );
  }

  revokeRefreshToken(token: string, clientId: string): Promise<RefreshToken | undefined> {
    const row = this.db
      .prepare('DELETE FROM oauth_tokens WHERE token_hash = ? AND client_id = ? AND kind = ? RETURNING data')
      .get(hashToken(token), clientId, 'refresh') as { data: string } | undefined;
    return Promise.resolve(
      row
        ? ({
            ...JSON.parse(row.data),
            token,
            expiresAt: new Date(JSON.parse(row.data).expiresAt),
          } as RefreshToken)
        : undefined,
    );
  }

  revokeGrant(grantId: string): Promise<void> {
    this.db.prepare('DELETE FROM oauth_tokens WHERE grant_id = ?').run(grantId);
    return Promise.resolve();
  }

  saveClientIdMetadataDocument(document: ClientIdMetadataDocument): Promise<void> {
    this.db
      .prepare('INSERT OR REPLACE INTO oauth_cimd (client_id, data, expires_at) VALUES (?, ?, ?)')
      .run(document.client.client_id, JSON.stringify(document.client), document.expiresAt.toISOString());
    return Promise.resolve();
  }

  getClientIdMetadataDocument(clientId: string): Promise<ClientIdMetadataDocument | undefined> {
    const row = this.db.prepare('SELECT data, expires_at FROM oauth_cimd WHERE client_id = ?').get(clientId) as
      | { data: string; expires_at: string }
      | undefined;
    if (!row) return Promise.resolve(undefined);
    return Promise.resolve({
      client: JSON.parse(row.data) as ClientRecord,
      expiresAt: new Date(row.expires_at),
    });
  }

  private storeToken(kind: 'access' | 'refresh', token: AccessToken | RefreshToken): void {
    const { token: raw, ...data } = token;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO oauth_tokens
          (token_hash, kind, client_id, user_id, grant_id, data, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        hashToken(raw),
        kind,
        token.clientId,
        token.userId ?? null,
        token.grantId ?? null,
        JSON.stringify(data),
        token.expiresAt.toISOString(),
      );
  }

  private getToken(kind: 'access' | 'refresh', raw: string): AccessToken | undefined {
    const row = this.db
      .prepare('SELECT data FROM oauth_tokens WHERE token_hash = ? AND kind = ?')
      .get(hashToken(raw), kind) as { data: string } | undefined;
    if (!row) return undefined;
    const data = JSON.parse(row.data) as Record<string, unknown> & { expiresAt: string };
    return { ...data, token: raw, expiresAt: new Date(data.expiresAt) } as AccessToken;
  }
}
