import type { Request } from 'express';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { Config } from './config.js';
import type { ApiKeyService } from './api-keys.js';
import type { PbSession } from './pb-session.js';
import type { OAuthServer } from 'mcp-oauth-server';
import { AuthError } from './errors.js';
import { safeEqual } from './crypto.js';

export const SCOPES = ['mcp:read', 'mcp:write', 'mcp:delete', 'offline_access'] as const;
export const RESOURCE_SCOPES = ['mcp:read', 'mcp:write', 'mcp:delete'] as const;

export type AuthenticatedAuthInfo = AuthInfo & { userId: string };

interface FailureState {
  count: number;
  resetAt: number;
}

export class Authenticator {
  private readonly failures = new Map<string, FailureState>();

  constructor(
    private readonly config: Config,
    private readonly oauth: OAuthServer,
    private readonly apiKeys: ApiKeyService,
    private readonly pbSession: PbSession,
  ) {}

  async authenticate(req: Request): Promise<AuthenticatedAuthInfo> {
    const header = req.headers.authorization?.trim();
    if (!header) throw new AuthError('authorization required');

    if (header.toLowerCase().startsWith('basic ')) {
      return this.authenticateBasic(req, header);
    }
    if (!header.toLowerCase().startsWith('bearer ')) {
      throw new AuthError('unsupported authorization scheme');
    }

    const token = header.slice(7).trim();
    if (!token) throw new AuthError('empty bearer token');

    if (token.startsWith(`${this.config.keyPrefix}_pat_`)) {
      const verified = this.apiKeys.verify(token);
      return {
        token,
        clientId: `api_key:${verified.id}`,
        scopes: verified.scopes,
        userId: verified.userId,
        extra: {
          userId: verified.userId,
          authMethod: 'api_key',
          keyId: verified.id,
          siteIds: verified.siteIds,
        },
      };
    }

    const info = await this.oauth.verifyAccessToken(token);
    const userId = info.userId;
    if (!userId) throw new AuthError('MCP access token has no user');
    return {
      ...info,
      userId,
      extra: { ...(info.extra || {}), userId, authMethod: 'oauth' },
    } as AuthenticatedAuthInfo;
  }

  /** Authenticates a product UI call that carries the user's PocketBase JWT. */
  async authenticatePbUser(req: Request): Promise<{ userId: string; token: string }> {
    const header = req.headers.authorization?.trim();
    if (!header || !header.toLowerCase().startsWith('bearer ')) {
      throw new AuthError('PocketBase bearer token required');
    }
    const token = header.slice(7).trim();
    if (token.startsWith(`${this.config.keyPrefix}_pat_`)) {
      throw new AuthError('use the PocketBase session token, not an API key');
    }
    return this.pbSession.validateAndStore(token);
  }

  private async authenticateBasic(req: Request, header: string): Promise<AuthenticatedAuthInfo> {
    if (this.config.basicAuth === 'off') throw new AuthError('basic auth is disabled');

    const encoded = header.slice(6).trim();
    let decoded: string;
    try {
      decoded = Buffer.from(encoded, 'base64').toString('utf8');
    } catch {
      throw new AuthError('invalid basic credentials');
    }
    const separator = decoded.indexOf(':');
    if (separator < 0) throw new AuthError('invalid basic credentials');
    const identity = decoded.slice(0, separator);
    const password = decoded.slice(separator + 1);
    if (!password) throw new AuthError('invalid basic credentials');

    if (this.config.basicAuth === 'api_key' || this.config.basicAuth === 'both') {
      try {
        const verified = this.apiKeys.verify(password);
        return {
          token: password,
          clientId: `api_key:${verified.id}`,
          scopes: verified.scopes,
          userId: verified.userId,
          extra: {
            userId: verified.userId,
            authMethod: 'api_key',
            keyId: verified.id,
            siteIds: verified.siteIds,
          },
        };
      } catch (error) {
        if (this.config.basicAuth === 'api_key') throw error;
      }
    }

    this.checkBasicRateLimit(req);
    try {
      const { userId } = await this.pbSession.passwordLogin(identity, password);
      return {
        token: 'basic',
        clientId: 'basic',
        scopes: [...SCOPES],
        userId,
        extra: { userId, authMethod: 'password' },
      };
    } catch {
      this.recordBasicFailure(req);
      throw new AuthError('invalid email or password');
    }
  }

  private key(req: Request): string {
    return `${req.ip || 'unknown'}:${String(req.headers['user-agent'] || '')}`;
  }

  private checkBasicRateLimit(req: Request): void {
    const state = this.failures.get(this.key(req));
    if (!state) return;
    if (Date.now() > state.resetAt) {
      this.failures.delete(this.key(req));
      return;
    }
    if (state.count >= 5) throw new AuthError('too many failed sign-in attempts', 429);
  }

  private recordBasicFailure(req: Request): void {
    const key = this.key(req);
    const current = this.failures.get(key);
    if (!current || Date.now() > current.resetAt) {
      this.failures.set(key, { count: 1, resetAt: Date.now() + 15 * 60 * 1000 });
    } else {
      current.count += 1;
    }
  }
}

export function challengeHeader(config: Config, status = 401): string {
  const metadata = new URL('/.well-known/oauth-protected-resource/mcp', config.publicUrl).toString();
  const scope = RESOURCE_SCOPES.join(' ');
  return `${status === 403 ? 'Bearer error="insufficient_scope", ' : 'Bearer '}resource_metadata="${metadata}", scope="${scope}"`;
}

export function userIdOf(auth: AuthInfo | undefined): string {
  const userId = (auth?.extra?.userId as string | undefined) || (auth as AuthenticatedAuthInfo | undefined)?.userId;
  if (!userId) throw new Error('unauthenticated');
  return userId;
}

export function hasScope(auth: AuthInfo | undefined, scope: string): boolean {
  return !!auth?.scopes?.some((value) => safeEqual(value, scope));
}
