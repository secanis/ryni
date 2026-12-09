import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createHash, randomBytes } from 'node:crypto';
import { buildApp, type BuiltApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const PB_TOKEN = 'pb-session-token-1234567890';
const PB_REFRESHED = 'pb-session-refreshed';

function mockFetch(activityStatus = 200) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/api/health')) return Response.json({ status: 'ok' });
    if (url.includes('/api/collections/users/auth-refresh')) {
      // PocketBase reads the token from the Authorization header, so a body
      // token would be rejected with 400. Guard the regression here.
      const auth = new Headers(init?.headers).get('Authorization');
      if (!auth || !auth.startsWith('pb-session-')) {
        return Response.json(
          { status: 400, message: 'The request requires valid record authorization token.' },
          { status: 400 },
        );
      }
      return Response.json({
        token: PB_REFRESHED,
        record: { id: 'user1234567890', collectionName: 'users', email: 'user@example.com' },
      });
    }
    if (url.includes('/api/collections/sites/records')) {
      return Response.json({
        page: 1,
        perPage: 50,
        totalItems: 1,
        items: [{ id: 'abcdefghij12345', name: 'Example site', kind: 'pageview' }],
      });
    }
    if (url.includes('/api/collections/users/auth-with-password')) {
      return Response.json({
        token: PB_REFRESHED,
        record: { id: 'user1234567890', collectionName: 'users', email: 'user@example.com' },
      });
    }
    if (url.includes('/api/ryni/activity')) {
      if (activityStatus >= 400) {
        return Response.json({ message: 'activity write failed' }, { status: activityStatus });
      }
      return Response.json({ id: 'evt1' });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

describe('MCP app', () => {
  let built: BuiltApp;
  let fetchMock: ReturnType<typeof mockFetch>;

  beforeEach(() => {
    fetchMock = mockFetch();
    vi.stubGlobal('fetch', fetchMock);
    const config = loadConfig({
      ...process.env,
      MCP_PUBLIC_URL: 'http://localhost:3000',
      MCP_SECRET_KEY: 'x'.repeat(32),
      MCP_API_KEY_PEPPER: 'test-pepper',
      PB_INTERNAL_URL: 'http://pb.test',
      MCP_ALLOWED_ORIGINS: 'http://localhost:3000',
    });
    built = buildApp(config, ':memory:');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports health when PocketBase is reachable', async () => {
    const res = await request(built.app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', db: true, pocketbase: true });
  });

  it('serves root authorization-server and protected-resource metadata', async () => {
    const as = await request(built.app).get('/.well-known/oauth-authorization-server');
    expect(as.status).toBe(200);
    expect(as.body.issuer).toBe('http://localhost:3000/');
    expect(as.body.authorization_endpoint).toBe('http://localhost:3000/oauth/authorize');
    expect(as.body.code_challenge_methods_supported).toContain('S256');

    const prm = await request(built.app).get('/.well-known/oauth-protected-resource');
    expect(prm.status).toBe(200);
    expect(prm.body.resource).toBe('http://localhost:3000/mcp');
    expect(prm.body.scopes_supported).toContain('mcp:read');
  });

  it('rejects MCP requests without a token', async () => {
    const res = await request(built.app)
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain('resource_metadata=');
  });

  it('creates, lists and revokes a user API key', async () => {
    const created = await request(built.app)
      .post('/oauth/keys')
      .set('Authorization', `Bearer ${PB_TOKEN}`)
      .send({ name: 'CI', scopes: ['mcp:read'], expiresInDays: 30 });
    expect(created.status).toBe(201);
    expect(created.body.key).toMatch(/^ryni_pat_[a-f0-9]+_[a-f0-9]+$/);

    const listed = await request(built.app)
      .get('/oauth/keys')
      .set('Authorization', `Bearer ${PB_TOKEN}`);
    expect(listed.status).toBe(200);
    expect(listed.body.keys).toHaveLength(1);
    expect(listed.body.keys[0].name).toBe('CI');

    const revoked = await request(built.app)
      .delete(`/oauth/keys/${listed.body.keys[0].id}`)
      .set('Authorization', `Bearer ${PB_TOKEN}`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.revoked).toBe(true);

    const after = await request(built.app)
      .get('/oauth/keys')
      .set('Authorization', `Bearer ${PB_TOKEN}`);
    expect(after.body.keys[0].revokedAt).not.toBeNull();
  });

  it('records API-key create and revoke as dashboard activity', async () => {
    const activityBodies = () =>
      (globalThis.fetch as any).mock.calls
        .filter((c: any[]) => String(c[0]).endsWith('/api/ryni/activity'))
        .map((c: any[]) => JSON.parse(c[1].body));

    const created = await request(built.app)
      .post('/oauth/keys')
      .set('Authorization', `Bearer ${PB_TOKEN}`)
      .send({ name: 'Laptop', scopes: ['mcp:read'] });
    expect(created.status).toBe(201);

    // The audit write is fire-and-forget after the response.
    await vi.waitFor(() => {
      expect(activityBodies().some((b: any) => b.action === 'apikey.created')).toBe(true);
    });

    const createdEvent = activityBodies().find((b: any) => b.action === 'apikey.created');
    expect(createdEvent).toMatchObject({
      source: 'dashboard',
      target_id: created.body.apiKey.id,
      target_label: 'Laptop',
    });
    expect(createdEvent).not.toHaveProperty('key');

    (globalThis.fetch as any).mockClear();
    const deleted = await request(built.app)
      .delete(`/oauth/keys/${created.body.apiKey.id}`)
      .set('Authorization', `Bearer ${PB_TOKEN}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.revoked).toBe(true);

    await vi.waitFor(() => {
      expect(activityBodies().some((b: any) => b.action === 'apikey.revoked')).toBe(true);
    });
    const revokedEvent = activityBodies().find((b: any) => b.action === 'apikey.revoked');
    expect(revokedEvent).toMatchObject({
      source: 'dashboard',
      target_id: created.body.apiKey.id,
      target_label: created.body.apiKey.id,
    });
  });

  it('still creates and revokes keys when the activity write fails', async () => {
    vi.stubGlobal('fetch', mockFetch(500));

    const created = await request(built.app)
      .post('/oauth/keys')
      .set('Authorization', `Bearer ${PB_TOKEN}`)
      .send({ name: 'Resilient', scopes: ['mcp:read'] });
    expect(created.status).toBe(201);
    expect(created.body.key).toMatch(/^ryni_pat_/);

    const deleted = await request(built.app)
      .delete(`/oauth/keys/${created.body.apiKey.id}`)
      .set('Authorization', `Bearer ${PB_TOKEN}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.revoked).toBe(true);
  });

  it('answers a JSON 400 when the active-key cap is reached', async () => {
    for (let i = 0; i < 20; i += 1) {
      const res = await request(built.app)
        .post('/oauth/keys')
        .set('Authorization', `Bearer ${PB_TOKEN}`)
        .send({ name: `Key ${i}`, scopes: ['mcp:read'] });
      expect(res.status).toBe(201);
    }

    const capped = await request(built.app)
      .post('/oauth/keys')
      .set('Authorization', `Bearer ${PB_TOKEN}`)
      .send({ name: 'One too many', scopes: ['mcp:read'] });
    expect(capped.status).toBe(400);
    expect(capped.body).toMatchObject({ error: 'invalid_request' });
    expect(capped.body.message).toContain('at most 20 active API keys');
  });

  it('authenticates an API key on the MCP endpoint', async () => {
    const created = await request(built.app)
      .post('/oauth/keys')
      .set('Authorization', `Bearer ${PB_TOKEN}`)
      .send({ name: 'Inspector', scopes: ['mcp:read'] });

    const res = await request(built.app)
      .post('/mcp')
      .set('Authorization', `Bearer ${created.body.key}`)
      .set('Accept', 'application/json, text/event-stream')
      .set('MCP-Protocol-Version', '2025-11-25')
      .set('Mcp-Method', 'tools/list')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2025-11-25',
            'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      });

    expect(res.status).toBe(200);
    const body = res.body?.result ? res.body : JSON.parse(res.text);
    expect(body.result.tools.some((tool: { name: string }) => tool.name === 'stats_visitors')).toBe(true);
  });

  it('calls a read tool with an API key and returns PB data', async () => {
    const created = await request(built.app)
      .post('/oauth/keys')
      .set('Authorization', `Bearer ${PB_TOKEN}`)
      .send({ name: 'Reader', scopes: ['mcp:read'] });

    const res = await request(built.app)
      .post('/mcp')
      .set('Authorization', `Bearer ${created.body.key}`)
      .set('Accept', 'application/json, text/event-stream')
      .set('MCP-Protocol-Version', '2025-11-25')
      .set('Mcp-Method', 'tools/call')
      .set('Mcp-Name', 'sites_list')
      .send({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'sites_list',
          arguments: {},
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2025-11-25',
            'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      });

    expect(res.status).toBe(200);
    const body = res.body?.result ? res.body : JSON.parse(res.text);
    expect(body.result.content[0].text).toContain('Example site');
    expect(body.result.isError).toBeUndefined();

    await request(built.app)
      .delete(`/oauth/keys/${created.body.apiKey.id}`)
      .set('Authorization', `Bearer ${PB_TOKEN}`);

    const revoked = await request(built.app)
      .post('/mcp')
      .set('Authorization', `Bearer ${created.body.key}`)
      .set('Accept', 'application/json, text/event-stream')
      .set('MCP-Protocol-Version', '2025-11-25')
      .set('Mcp-Method', 'tools/list')
      .send({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/list',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2025-11-25',
            'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      });
    expect(revoked.status).toBe(401);
  });

  it('completes OAuth consent + code exchange and uses the token', async () => {
    const client = await request(built.app)
      .post('/oauth/register')
      .send({
        client_name: 'Test client',
        redirect_uris: ['http://localhost:12345/callback'],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
      });
    expect(client.status).toBe(201);

    const { verifier, challenge } = pkce();
    const authorize = await request(built.app).get('/oauth/authorize').query({
      client_id: client.body.client_id,
      redirect_uri: 'http://localhost:12345/callback',
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'mcp:read',
      resource: 'http://localhost:3000/mcp',
      state: 'abc',
    });
    expect(authorize.status).toBe(302);
    expect(authorize.headers.location).toContain('http://localhost:3000/mcp/consent');

    const agent = request.agent(built.app);
    const start = await agent.post('/oauth/consent/start').send({
      pbToken: PB_TOKEN,
      params: {
        client_id: client.body.client_id,
        redirect_uri: 'http://localhost:12345/callback',
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'mcp:read',
        resource: 'http://localhost:3000/mcp',
        state: 'abc',
      },
    });
    expect(start.status).toBe(200);
    expect(start.body.client.name).toBe('Test client');

    const confirm = await agent.post('/oauth/consent/confirm').type('form').send({
      csrf: start.body.csrf,
      request_id: start.body.requestId,
    });
    // Responds with the client redirect URL instead of a 3xx: the browser page
    // is subject to `form-action 'self'`, which blocks a form-driven navigation
    // to the cross-origin redirect_uri. The SPA performs the navigation itself.
    expect(confirm.status).toBe(200);
    expect(typeof confirm.body.redirect).toBe('string');
    const location = new URL(confirm.body.redirect);
    expect(location.origin).toBe('http://localhost:12345');
    expect(location.searchParams.get('state')).toBe('abc');
    const code = location.searchParams.get('code');
    expect(code).toBeTruthy();

    const token = await request(built.app).post('/oauth/token').type('form').send({
      grant_type: 'authorization_code',
      client_id: client.body.client_id,
      code,
      code_verifier: verifier,
      redirect_uri: 'http://localhost:12345/callback',
      resource: 'http://localhost:3000/mcp',
    });
    expect(token.status).toBe(200);
    expect(token.body.access_token).toBeTruthy();
    expect(token.body.refresh_token).toBeTruthy();

    const refreshed = await request(built.app).post('/oauth/token').type('form').send({
      grant_type: 'refresh_token',
      client_id: client.body.client_id,
      refresh_token: token.body.refresh_token,
      resource: 'http://localhost:3000/mcp',
    });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.access_token).toBeTruthy();

    const mcp = await request(built.app)
      .post('/mcp')
      .set('Authorization', `Bearer ${token.body.access_token}`)
      .set('Accept', 'application/json, text/event-stream')
      .set('MCP-Protocol-Version', '2025-11-25')
      .set('Mcp-Method', 'tools/list')
      .send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2025-11-25',
            'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      });
    expect(mcp.status).toBe(200);
  });

  it('returns the denial redirect URL instead of redirecting the form', async () => {
    const client = await request(built.app)
      .post('/oauth/register')
      .send({
        client_name: 'Deny client',
        redirect_uris: ['http://localhost:23456/callback'],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code'],
      });
    expect(client.status).toBe(201);

    const { challenge } = pkce();
    const agent = request.agent(built.app);
    const start = await agent.post('/oauth/consent/start').send({
      pbToken: PB_TOKEN,
      params: {
        client_id: client.body.client_id,
        redirect_uri: 'http://localhost:23456/callback',
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'mcp:read',
        state: 'deny-state',
      },
    });
    expect(start.status).toBe(200);

    const deny = await agent.post('/oauth/consent/deny').type('form').send({
      csrf: start.body.csrf,
      request_id: start.body.requestId,
    });
    expect(deny.status).toBe(200);
    const location = new URL(deny.body.redirect);
    expect(location.origin).toBe('http://localhost:23456');
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('state')).toBe('deny-state');
    expect(location.searchParams.get('code')).toBeNull();
  });
});
