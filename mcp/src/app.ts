import express, { type NextFunction, type Request, type Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  OAuthServer,
  createOAuthMetadata,
  mcpAuthRouter,
} from 'mcp-oauth-server';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import type { Config } from './config.js';
import { openDatabase, type Database } from './db.js';
import { loadConfig } from './config.js';
import { SqliteOAuthModel } from './oauth-model.js';
import { PbClient } from './pb.js';
import { PbSession } from './pb-session.js';
import { ApiKeyService } from './api-keys.js';
import { Authenticator, SCOPES, challengeHeader } from './auth.js';
import { ConsentService } from './consent.js';
import { registerTools } from './tools.js';
import { AuthError } from './errors.js';

export interface AppServices {
  config: Config;
  db: Database;
  oauth: OAuthServer;
  model: SqliteOAuthModel;
  pb: PbClient;
  pbSession: PbSession;
  apiKeys: ApiKeyService;
  authenticator: Authenticator;
  consent: ConsentService;
}

export interface BuiltApp {
  app: express.Express;
  services: AppServices;
}

function jsonError(res: Response, status: number, message: string): void {
  res.status(status).json({ error: status === 401 ? 'unauthorized' : 'invalid_request', message });
}

// Activity rows for API-key changes are owned by the MCP sidecar (PocketBase
// cannot see the key store). The human acts in the dashboard, so the source is
// `dashboard`, and the call is best-effort: an audit failure must never fail
// or roll back the key operation. The raw key is never part of the payload.
async function recordActivity(
  pbSession: PbSession,
  userId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await pbSession.request(userId, '/api/ryni/activity', {
      method: 'POST',
      body: JSON.stringify({ source: 'dashboard', site: '', changes: [], ...payload }),
    });
  } catch {
    // never fail the key operation
  }
}

function originAllowed(config: Config, origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    return config.allowedOrigins.includes(new URL(origin).origin);
  } catch {
    return false;
  }
}

export function buildApp(config: Config = loadConfig(), dbPath = config.dbPath): BuiltApp {
  const db = openDatabase(dbPath);
  const model = new SqliteOAuthModel(db, config.secretKey);
  const pb = new PbClient(config.pbInternalUrl);
  const pbSession = new PbSession(db, pb, config.secretKey);
  const apiKeys = new ApiKeyService(db, config.keyPrefix, config.apiKeyPepper);

  const oauthBase = new URL('/oauth', config.publicUrl);
  const oauth = new OAuthServer({
    model,
    issuerUrl: config.publicUrl,
    authorizationUrl: new URL('/mcp/consent', config.publicUrl),
    resourceServerUrl: config.resourceUrl,
    scopesSupported: [...SCOPES],
    accessTokenLifetime: config.accessTokenTtl,
    refreshTokenLifetime: config.refreshTokenTtl,
    dynamicClientRegistration: config.enableDcr,
    clientIdMetadataDocuments: config.enableCimd
      ? config.cimdAllowedDomains.length
        ? {
            validateClientIdUrl: (url: URL) =>
              config.cimdAllowedDomains.includes(url.hostname.toLowerCase()),
          }
        : true
      : false,
    grantTypes: ['authorization_code', 'refresh_token'],
    errorHandler: (step: string, error: Error) => {
      console.error(`[oauth] ${step}: ${error.message}`);
    },
  });

  const authenticator = new Authenticator(config, oauth, apiKeys, pbSession);
  const consent = new ConsentService(db, config, oauth, pbSession);

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  app.get('/healthz', async (_req, res) => {
    let dbOk = true;
    try {
      db.prepare('SELECT 1').get();
    } catch {
      dbOk = false;
    }
    const pbOk = await pb.health();
    const ok = dbOk && pbOk;
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', db: dbOk, pocketbase: pbOk });
  });

  // Root metadata aliases: MCP clients normally discover the path-specific
  // documents, but some try RFC 8414's root well-known URL first.
  const oauthMetadata = createOAuthMetadata({
    provider: oauth,
    baseUrl: oauthBase,
    scopesSupported: [...SCOPES],
  });
  app.get('/.well-known/oauth-authorization-server', (_req, res) => {
    res.json(oauthMetadata);
  });
  app.get('/.well-known/oauth-protected-resource', (_req, res) => {
    res.json({
      resource: config.resourceUrl.href,
      authorization_servers: [config.publicUrl.href],
      scopes_supported: [...SCOPES],
      resource_name: 'RÝNI MCP',
    });
  });

  app.use(
    mcpAuthRouter({
      provider: oauth,
      baseUrl: oauthBase,
      resourceServerUrl: config.resourceUrl,
      scopesSupported: [...SCOPES],
      resourceName: 'RÝNI MCP',
      // Hosted MCP clients refresh many users from a small set of IPs.
      tokenOptions: { rateLimit: { max: 500 } },
    }),
  );

  const consentRateLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 100,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'too_many_requests', message: 'consent rate limit exceeded' },
  });
  const keyRateLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'too_many_requests', message: 'API key request rate limit exceeded' },
  });

  app.post('/oauth/consent/start', consentRateLimit, consent.start);
  app.post('/oauth/consent/confirm', consentRateLimit, consent.confirm);
  app.post('/oauth/consent/deny', consentRateLimit, consent.deny);

  const requirePbUser = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await authenticator.authenticatePbUser(req);
      (req as any).pbUser = session;
      next();
    } catch (error) {
      jsonError(res, error instanceof AuthError ? error.status : 401, error instanceof Error ? error.message : 'unauthorized');
    }
  };

  const keyInput = z.object({
    name: z.string().min(1).max(100),
    scopes: z.array(z.enum(['mcp:read', 'mcp:write', 'mcp:delete'])).min(1),
    siteIds: z.array(z.string()).max(200).optional().nullable(),
    expiresInDays: z.number().int().min(0).max(3650).optional().nullable(),
  });

  app.get('/oauth/keys', keyRateLimit, requirePbUser, (req, res) => {
    const userId = (req as any).pbUser.userId as string;
    res.json({ keys: apiKeys.list(userId) });
  });

  app.post('/oauth/keys', keyRateLimit, requirePbUser, (req, res) => {
    const parsed = keyInput.safeParse(req.body);
    if (!parsed.success) {
      jsonError(res, 400, 'invalid API key request');
      return;
    }
    const userId = (req as any).pbUser.userId as string;
    const created = apiKeys.create(userId, {
      name: parsed.data.name,
      scopes: parsed.data.scopes,
      siteIds: parsed.data.siteIds ?? null,
      expiresInDays: parsed.data.expiresInDays ?? null,
    });
    // Fire-and-forget: a slow or failing audit write must neither delay nor
    // fail the key response, and recordActivity swallows its own errors.
    void recordActivity(pbSession, userId, {
      action: 'apikey.created',
      target_id: created.record.id,
      target_label: created.record.name,
    });
    res.status(201).json({ key: created.key, apiKey: created.record });
  });

  app.delete('/oauth/keys/:id', keyRateLimit, requirePbUser, (req, res) => {
    const userId = (req as any).pbUser.userId as string;
    const id = String(req.params.id);
    const revoked = apiKeys.revoke(userId, id);
    if (revoked) {
      void recordActivity(pbSession, userId, {
        action: 'apikey.revoked',
        target_id: id,
        target_label: id,
      });
    }
    res.json({ revoked });
  });

  const mcpRateLimit = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'too_many_requests', message: 'MCP request rate limit exceeded' },
  });

  app.post('/mcp', mcpRateLimit, async (req: Request, res: Response) => {
    if (!originAllowed(config, req.headers.origin)) {
      res.status(403).json({ error: 'forbidden', message: 'origin is not allowed' });
      return;
    }
    let auth;
    try {
      auth = await authenticator.authenticate(req);
    } catch (error) {
      res.setHeader('WWW-Authenticate', challengeHeader(config));
      jsonError(res, error instanceof AuthError ? error.status : 401, error instanceof Error ? error.message : 'unauthorized');
      return;
    }

    const server = new McpServer({
      name: 'ryni-mcp',
      version: process.env.RYNI_VERSION || 'dev',
    });
    registerTools(server, { db, pb: pbSession });

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: 1024 * 1024,
    });

    try {
      await server.connect(transport);
      (req as any).auth = auth;
      await transport.handleRequest(req, res, req.body);
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
    } catch (error) {
      console.error('[mcp] request failed:', error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32603, message: 'internal server error' },
        });
      }
    }
  });

  app.get('/mcp', (_req, res) => {
    res.status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'method not allowed' } });
  });
  app.delete('/mcp', (_req, res) => {
    res.status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'method not allowed' } });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  // Synchronous route handlers let Express 4 catch their throws, but left
  // unhandled they surface as an HTML 500 (or a process crash if a handler is
  // ever made async again). Answer with JSON instead.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (error instanceof AuthError) {
      jsonError(res, error.status, error.message);
      return;
    }
    console.error('[app] unhandled error:', error instanceof Error ? error.message : error);
    res.status(500).json({ error: 'internal', message: 'internal server error' });
  });

  return {
    app,
    services: { config, db, oauth, model, pb, pbSession, apiKeys, authenticator, consent },
  };
}

