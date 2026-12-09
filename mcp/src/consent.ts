import type { Request, Response } from 'express';
import { z } from 'zod';
import { OAuthError, redirectUriMatches, type OAuthServer } from 'mcp-oauth-server';
import type { Database } from './db.js';
import type { Config } from './config.js';
import type { PbSession } from './pb-session.js';
import { AuthError, ValidationError } from './errors.js';
import { randomToken, safeEqual } from './crypto.js';
import { SCOPES } from './auth.js';

const SESSION_TTL_MS = 10 * 60 * 1000;
const COOKIE = 'ryni_mcp_consent';

const StartSchema = z.object({
  pbToken: z.string().min(8),
  params: z.record(z.string(), z.string()),
});

interface ConsentData {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  state?: string;
  resource?: string;
}

interface ConsentSession {
  id: string;
  user_id: string;
  data: string;
  csrf: string;
  expires_at: string;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function cookieOptions(config: Config) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.publicUrl.protocol === 'https:',
    path: '/oauth/consent',
    maxAge: SESSION_TTL_MS,
  };
}

export class ConsentService {
  constructor(
    private readonly db: Database,
    private readonly config: Config,
    private readonly oauth: OAuthServer,
    private readonly pbSession: PbSession,
  ) {}

  start = async (req: Request, res: Response): Promise<void> => {
    const parsed = StartSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', message: 'invalid consent request' });
      return;
    }

    let params: ReturnType<ConsentService['validateParams']>;
    let pbUser: { userId: string; token: string };
    try {
      params = this.validateParams(parsed.data.params);
      pbUser = await this.pbSession.validateAndStore(parsed.data.pbToken);
    } catch (error) {
      const status = error instanceof AuthError ? error.status : 400;
      res.status(status).json({
        error: error instanceof AuthError ? 'unauthorized' : 'invalid_request',
        message: error instanceof Error ? error.message : 'invalid request',
      });
      return;
    }

    const client = await this.oauth.getClient(params.client_id);
    if (!client) {
      res.status(400).json({ error: 'invalid_client', message: 'unknown client' });
      return;
    }

    if (!client.redirect_uris.some((registered: string) => redirectUriMatches(params.redirect_uri, registered))) {
      res.status(400).json({ error: 'invalid_request', message: 'unregistered redirect_uri' });
      return;
    }

    const scopes = params.scope ? params.scope.split(/\s+/).filter(Boolean) : [...SCOPES];
    if (!scopes.length || scopes.some((scope) => !SCOPES.includes(scope as (typeof SCOPES)[number]))) {
      res.status(400).json({ error: 'invalid_scope', message: 'unsupported scope' });
      return;
    }

    if (params.resource) {
      let requested: string;
      try {
        requested = new URL(params.resource).href.replace(/\/$/, '');
      } catch {
        res.status(400).json({ error: 'invalid_target', message: 'resource must be an absolute URL' });
        return;
      }
      const expected = this.config.resourceUrl.href.replace(/\/$/, '');
      if (requested !== expected) {
        res.status(400).json({ error: 'invalid_target', message: 'resource does not match this MCP server' });
        return;
      }
    }

    const { userId } = pbUser;
    const id = randomToken(24);
    const csrf = randomToken(24);
    const data: ConsentData = {
      clientId: client.client_id,
      redirectUri: params.redirect_uri,
      codeChallenge: params.code_challenge,
      scopes,
      state: params.state,
      resource: params.resource,
    };
    this.db
      .prepare('INSERT INTO consent_sessions (id, user_id, data, csrf, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, userId, JSON.stringify(data), csrf, new Date(Date.now() + SESSION_TTL_MS).toISOString());

    res.cookie(COOKIE, id, cookieOptions(this.config));
    res.json({
      requestId: id,
      csrf,
      client: {
        name: client.client_name || client.client_id,
        uri: client.client_uri || null,
      },
      redirectHost: (() => {
        try {
          return new URL(params.redirect_uri).host;
        } catch {
          return params.redirect_uri;
        }
      })(),
      scopes,
    });
  };

  confirm = async (req: Request, res: Response): Promise<void> => {
    const session = this.loadSession(req);
    if (!session || !safeEqual(session.csrf, String(req.body.csrf || ''))) {
      res.status(403).json({ error: 'invalid_request', message: 'consent session is invalid or expired' });
      return;
    }

    const data = JSON.parse(session.data) as ConsentData;
    const client = await this.oauth.getClient(data.clientId);
    if (!client) {
      this.deleteSession(session.id, res);
      res.status(400).json({ error: 'invalid_client', message: 'unknown client' });
      return;
    }

    // Consume the consent session before redirecting: authenticate() ends the
    // response, and setting a cookie after that throws ERR_HTTP_HEADERS_SENT.
    this.deleteSession(session.id, res);
    try {
      const redirect = await this.authenticate(client, data, session.user_id);
      res.json({ redirect });
    } catch (error) {
      res.json({ redirect: this.errorRedirectUrl(data, error) });
    }
  };

  deny = async (req: Request, res: Response): Promise<void> => {
    const session = this.loadSession(req);
    if (!session || !safeEqual(session.csrf, String(req.body.csrf || ''))) {
      res.status(403).json({ error: 'invalid_request', message: 'consent session is invalid or expired' });
      return;
    }
    const data = JSON.parse(session.data) as ConsentData;
    this.deleteSession(session.id, res);
    const target = new URL(data.redirectUri);
    target.searchParams.set('error', 'access_denied');
    target.searchParams.set('error_description', 'The user denied the request');
    if (data.state) target.searchParams.set('state', data.state);
    if (this.oauth.issuerUrl) target.searchParams.set('iss', this.oauth.issuerUrl.href);
    res.json({ redirect: target.toString() });
  };

  /**
   * Runs the authorization step and returns the client redirect URL.
   *
   * `OAuthServer.authenticate()` finishes by redirecting the response, but the
   * consent page is served under `Content-Security-Policy: form-action 'self'`.
   * A form submission that ends in a 3xx to the client's cross-origin
   * redirect_uri is blocked by the browser, so the SPA reads the URL from the
   * JSON body and navigates itself (navigations are not covered by
   * form-action).
   */
  private async authenticate(
    client: Parameters<OAuthServer['authenticate']>[0],
    data: ConsentData,
    userId: string,
  ): Promise<string> {
    let redirect = '';
    await this.oauth.authenticate(
      client,
      {
        redirectUri: data.redirectUri,
        codeChallenge: data.codeChallenge,
        scopes: data.scopes,
        state: data.state,
        resource: data.resource ? new URL(data.resource) : undefined,
      },
      userId,
      {
        redirect: (url: string) => {
          redirect = url;
        },
      } as unknown as Response,
    );
    if (!redirect) throw new Error('authorization did not produce a redirect');
    return redirect;
  }

  private validateParams(input: Record<string, string>) {
    for (const key of ['client_id', 'redirect_uri', 'code_challenge'] as const) {
      if (!input[key]) throw new ValidationError(`${key} is required`);
    }
    if (input.response_type !== 'code') throw new ValidationError('response_type must be code');
    if (input.code_challenge_method !== 'S256') throw new ValidationError('PKCE S256 is required');
    return {
      client_id: input.client_id,
      redirect_uri: input.redirect_uri,
      code_challenge: input.code_challenge,
      scope: input.scope,
      state: input.state,
      resource: input.resource,
    };
  }

  private loadSession(req: Request): ConsentSession | null {
    const id = parseCookies(req.headers.cookie)[COOKIE];
    if (!id) return null;
    const row = this.db
      .prepare('SELECT id, user_id, data, csrf, expires_at FROM consent_sessions WHERE id = ?')
      .get(id) as ConsentSession | undefined;
    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      this.db.prepare('DELETE FROM consent_sessions WHERE id = ?').run(id);
      return null;
    }
    return row;
  }

  private deleteSession(id: string, res: Response): void {
    this.db.prepare('DELETE FROM consent_sessions WHERE id = ?').run(id);
    res.clearCookie(COOKIE, { path: '/oauth/consent' });
  }

  private errorRedirectUrl(data: ConsentData, error: unknown): string {
    const target = new URL(data.redirectUri);
    if (error instanceof OAuthError) {
      target.searchParams.set('error', error.errorCode);
      target.searchParams.set('error_description', error.message);
    } else {
      target.searchParams.set('error', 'server_error');
    }
    if (data.state) target.searchParams.set('state', data.state);
    if (this.oauth.issuerUrl) target.searchParams.set('iss', this.oauth.issuerUrl.href);
    return target.toString();
  }
}
