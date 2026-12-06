import { randomBytes } from 'node:crypto';
import type { Database } from './db.js';
import { hashApiKey, safeEqual } from './crypto.js';
import { AuthError } from './errors.js';

export interface ApiKeyRecord {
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

export interface VerifiedApiKey {
  id: string;
  userId: string;
  scopes: string[];
  siteIds: string[] | null;
}

const MAX_ACTIVE_KEYS = 20;

interface Row {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  key_id: string;
  hash: string;
  scopes: string;
  site_ids: string | null;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

function rowToRecord(row: Row): ApiKeyRecord {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: JSON.parse(row.scopes) as string[],
    siteIds: row.site_ids ? (JSON.parse(row.site_ids) as string[]) : null,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

export class ApiKeyService {
  constructor(
    private readonly db: Database,
    private readonly prefix: string,
    private readonly pepper: string,
  ) {}

  create(userId: string, input: CreateApiKeyInput): { key: string; record: ApiKeyRecord } {
    const active = this.db
      .prepare('SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL')
      .get(userId) as { n: number };
    if (active.n >= MAX_ACTIVE_KEYS) {
      throw new AuthError(`at most ${MAX_ACTIVE_KEYS} active API keys are allowed`, 400);
    }

    const id = randomBytes(9).toString('hex');
    const keyId = randomBytes(6).toString('hex');
    const secret = randomBytes(32).toString('hex');
    const key = `${this.prefix}_pat_${keyId}_${secret}`;
    const displayPrefix = `${this.prefix}_pat_${keyId}`;
    const now = new Date();
    const expiresAt =
      input.expiresInDays && input.expiresInDays > 0
        ? new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
        : null;

    this.db
      .prepare(
        `INSERT INTO api_keys
          (id, user_id, name, prefix, key_id, hash, scopes, site_ids, created_at, expires_at, last_used_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run(
        id,
        userId,
        input.name,
        displayPrefix,
        keyId,
        hashApiKey(secret, this.pepper),
        JSON.stringify(input.scopes),
        input.siteIds && input.siteIds.length ? JSON.stringify(input.siteIds) : null,
        now.toISOString(),
        expiresAt,
      );

    return {
      key,
      record: {
        id,
        name: input.name,
        prefix: displayPrefix,
        scopes: input.scopes,
        siteIds: input.siteIds && input.siteIds.length ? input.siteIds : null,
        createdAt: now.toISOString(),
        expiresAt,
        lastUsedAt: null,
        revokedAt: null,
      },
    };
  }

  list(userId: string): ApiKeyRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM api_keys WHERE user_id = ? ORDER BY created_at DESC')
      .all(userId) as unknown as Row[];
    return rows.map(rowToRecord);
  }

  revoke(userId: string, id: string): boolean {
    const row = this.db
      .prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), id, userId);
    return Number(row.changes) > 0;
  }

  verify(key: string): VerifiedApiKey {
    if (!key.startsWith(`${this.prefix}_pat_`)) throw new AuthError('invalid API key');
    const rest = key.slice(`${this.prefix}_pat_`.length);
    const split = rest.indexOf('_');
    if (split <= 0 || split === rest.length - 1) throw new AuthError('invalid API key');
    const keyId = rest.slice(0, split);
    const secret = rest.slice(split + 1);

    const row = this.db.prepare('SELECT * FROM api_keys WHERE key_id = ?').get(keyId) as Row | undefined;
    if (!row || row.revoked_at) throw new AuthError('invalid API key');
    if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) throw new AuthError('API key expired');
    if (!safeEqual(row.hash, hashApiKey(secret, this.pepper))) throw new AuthError('invalid API key');

    const now = new Date();
    if (!row.last_used_at || now.getTime() - new Date(row.last_used_at).getTime() > 60_000) {
      this.db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(now.toISOString(), row.id);
    }

    return {
      id: row.id,
      userId: row.user_id,
      scopes: JSON.parse(row.scopes) as string[],
      siteIds: row.site_ids ? (JSON.parse(row.site_ids) as string[]) : null,
    };
  }
}
