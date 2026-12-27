import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import PocketBase from 'pocketbase';

// RÝNI instance telemetry integration test.
//
// Three throwaway PocketBase containers run on --network=host and post to a
// local Node mock server, so no ping ever leaves the machine. The shared
// vitest container (tests/global-setup.ts -> ../setup.ts) is untouched; these
// containers bind dedicated host ports (18091/18092/18093) alongside it.

const PB_IMAGE = 'localhost/ryni-pocketbase:test';
const ADMIN_EMAIL = 'admin@telemetry.test';
const ADMIN_PASSWORD = 'admin12345678test';
const PORT_A = 18091;
const PORT_B = 18092;
const PORT_C = 18093;
const PORT_D = 18094;
const PORT_E = 18095;

const CLI = (() => {
  try {
    execSync('command -v docker', { stdio: 'ignore' });
    return 'docker';
  } catch {
    return 'podman';
  }
})();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- mock telemetry endpoint -------------------------------------------------
let mock: http.Server | null = null;
let mockPort = 0;
let mockStatus = 204;
const received: any[] = [];

function startMock(): Promise<void> {
  if (mock) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        try {
          received.push(JSON.parse(body || '{}'));
        } catch {
          received.push({});
        }
        res.writeHead(mockStatus);
        res.end();
      });
    });
    srv.on('error', reject);
    srv.listen(mockPort || 0, '127.0.0.1', () => {
      mock = srv;
      mockPort = (srv.address() as AddressInfo).port;
      resolve();
    });
  });
}

function stopMock(): Promise<void> {
  if (!mock) return Promise.resolve();
  return new Promise((resolve) => {
    mock!.close(() => {
      mock = null;
      resolve();
    });
  });
}

// --- container helpers -------------------------------------------------------
const CONTAINERS: string[] = [];

function rmContainer(name: string): void {
  try {
    execSync(`${CLI} rm -f -v ${name}`, { stdio: 'ignore' });
  } catch {}
}

async function launchPB(name: string, port: number, extraEnv: Record<string, string>): Promise<PocketBase> {
  rmContainer(name);
  CONTAINERS.push(name);
  const envFlags = [
    `-e PB_SUPERUSER_EMAIL=${ADMIN_EMAIL}`,
    `-e PB_SUPERUSER_PASSWORD=${ADMIN_PASSWORD}`,
    `-e PB_HTTP_ADDR=0.0.0.0:${port}`,
    ...Object.entries(extraEnv).map(([k, v]) => `-e ${k}=${JSON.stringify(v)}`),
  ].join(' ');
  execSync(`${CLI} run -d --name ${name} --network=host ${envFlags} ${PB_IMAGE}`, { stdio: 'ignore' });

  const url = `http://127.0.0.1:${port}`;
  const pb = new PocketBase(url);
  const deadline = Date.now() + 300_000;
  let lastErr: unknown = null;
  while (Date.now() < deadline) {
    try {
      await pb.collection('_superusers').authWithPassword(ADMIN_EMAIL, ADMIN_PASSWORD);
      return pb;
    } catch (e) {
      lastErr = e;
      await sleep(500);
    }
  }
  throw new Error(`PB container ${name} not ready after 300s: ${String(lastErr)}`);
}

function cleanupContainers(): void {
  for (const n of CONTAINERS) rmContainer(n);
}

async function waitPastMinuteBoundary(): Promise<void> {
  const now = Date.now();
  const nextMinute = Math.floor(now / 60000) * 60000 + 60000;
  await sleep(nextMinute - now + 1500);
}

async function waitUntil(fn: () => boolean | Promise<boolean>, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(250);
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

async function postPing(port: number, force: boolean, token: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/ryni/telemetry/ping`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ force }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

function siteBody(suffix: string) {
  const id = `tel-${suffix}-${Date.now()}`;
  return { name: `Telemetry ${suffix}`, tracking_id: id, endpoint_slug: id };
}

describe('RÝNI telemetry: POST /api/ryni/telemetry/ping', () => {
  let pbA: PocketBase;
  let pbB: PocketBase;
  let pbC: PocketBase;
  let pbD: PocketBase;
  let pbE: PocketBase;

  beforeAll(async () => {
    await startMock();
    const endpoint = `http://127.0.0.1:${mockPort}`;
    const suffix = String(process.pid);
    pbA = await launchPB(`ryni-telemetry-A-${suffix}`, PORT_A, {
      RYNI_VERSION: 'v9.9.9-test',
      RYNI_COMMIT: '0123456789abcdef',
      RYNI_DEPLOYMENT: 'docker',
      RYNI_TELEMETRY_ENDPOINT: endpoint,
    });
    pbB = await launchPB(`ryni-telemetry-B-${suffix}`, PORT_B, {
      RYNI_TELEMETRY: '0',
      RYNI_TELEMETRY_ENDPOINT: endpoint,
    });
    pbC = await launchPB(`ryni-telemetry-C-${suffix}`, PORT_C, {
      RYNI_TELEMETRY_ENDPOINT: endpoint,
    });
    pbD = await launchPB(`ryni-telemetry-D-${suffix}`, PORT_D, {
      RYNI_VERSION: 'v9.9.9-auto',
      RYNI_COMMIT: 'abcdef0123456789',
      RYNI_DEPLOYMENT: 'helm',
      RYNI_TELEMETRY_ENDPOINT: endpoint,
    });
    pbE = await launchPB(`ryni-telemetry-E-${suffix}`, PORT_E, {
      RYNI_TELEMETRY_ENDPOINT: 'http://127.0.0.1:1',
    });
    // D already has a site before the boot cron tick, so it must auto-ping.
    await pbD.collection('sites').create(siteBody('D'));
    await waitPastMinuteBoundary();
  }, 600_000);

  afterAll(async () => {
    cleanupContainers();
    await stopMock();
  }, 60_000);

  describe('E — in-memory attempt throttle', () => {
    it('failed first non-forced ping is not retried immediately, last_ping stays empty', async () => {
      await pbE.collection('sites').create(siteBody('E'));
      const first = await postPing(PORT_E, false, pbE.authStore.token);
      expect(first.status).toBe(200);
      expect(first.body.ok).toBe(false);

      const second = await postPing(PORT_E, false, pbE.authStore.token);
      expect(second.status).toBe(200);
      expect(second.body).toMatchObject({ ok: true, skipped: 'recent' });

      const list = await pbE.collection('instance_settings').getList(1, 1);
      expect(list.items.length).toBe(1);
      expect(list.items[0].telemetry_last_ping || '').toBe('');
    });
  });

  describe('D — boot cron auto-ping', () => {
    it('pings automatically after boot with a configured instance, then throttles recent', async () => {
      await waitUntil(() => received.some((p) => p.version === 'v9.9.9-auto'));
      const auto = received.filter((p) => p.version === 'v9.9.9-auto');
      expect(auto.length).toBe(1);
      expect(auto[0]).toEqual({
        instance_id: expect.stringMatching(/^[0-9a-f]{32}$/),
        version: 'v9.9.9-auto',
        build: 'abcdef0',
        deployment: 'helm',
      });

      const list = await pbD.collection('instance_settings').getList(1, 1);
      expect(list.items.length).toBe(1);
      expect(String(list.items[0].telemetry_last_ping || '')).not.toBe('');

      const before = received.length;
      const recent = await postPing(PORT_D, false, pbD.authStore.token);
      expect(recent.status).toBe(200);
      expect(recent.body).toMatchObject({ ok: true, skipped: 'recent' });
      expect(received.length).toBe(before);
    });
  });

  describe('A — main container: payload shape, opt-out, endpoint failure', () => {
    let siteId = '';
    let regularUserId = '';
    let regularUserToken = '';

    it('first ping on a configured instance creates one settings row and sends identity only', async () => {
      received.length = 0;
      const site = await pbA.collection('sites').create(siteBody('A'));
      siteId = site.id;

      const r = await postPing(PORT_A, true, pbA.authStore.token);
      expect(r.status).toBe(200);
      expect(r.body.ok).toBe(true);
      expect(r.body.statusCode).toBe(204);
      expect(received.length).toBe(1);

      expect(received[0]).toEqual({
        instance_id: expect.stringMatching(/^[0-9a-f]{32}$/),
        version: 'v9.9.9-test',
        build: '0123456',
        deployment: 'docker',
      });
      expect(Object.keys(received[0]).sort()).toEqual([
        'build', 'deployment', 'instance_id', 'version',
      ]);

      const list = await pbA.collection('instance_settings').getList(1, 10);
      expect(list.items.length).toBe(1);
      expect(list.items[0].telemetry_instance_id).toMatch(/^[0-9a-f]{32}$/);
      expect(list.items[0].telemetry_instance_id).toBe(received[0].instance_id);
    });

    it('second forced ping reuses the id; a regular user gets 403', async () => {
      const email = `tel-${Date.now()}@ryni.test`;
      const password = 'testpassword123456';
      const user = await pbA.collection('users').create({
        email,
        password,
        passwordConfirm: password,
        name: 'Telemetry User',
      });
      regularUserId = user.id;
      const userPb = new PocketBase(`http://127.0.0.1:${PORT_A}`);
      await userPb.collection('users').authWithPassword(email, password);
      regularUserToken = userPb.authStore.token;

      const r = await postPing(PORT_A, true, pbA.authStore.token);
      expect(r.status).toBe(200);
      expect(r.body.ok).toBe(true);
      expect(r.body.statusCode).toBe(204);
      expect(received.length).toBe(2);
      expect(received[1]).toEqual(received[0]);

      const forbidden = await postPing(PORT_A, true, regularUserToken);
      expect(forbidden.status).toBe(403);
    });

    it('forced ping against a 500 endpoint reports ok:false and does not advance last_ping', async () => {
      const list = await pbA.collection('instance_settings').getList(1, 1);
      const settingsId = list.items[0].id;
      const before = await pbA.collection('instance_settings').getOne(settingsId);
      const lastBefore = before.telemetry_last_ping;

      mockStatus = 500;
      let r;
      try {
        r = await postPing(PORT_A, true, pbA.authStore.token);
      } finally {
        mockStatus = 204;
      }

      expect(r!.status).toBe(200);
      expect(r!.body).toMatchObject({ ok: false, statusCode: 500 });

      const after = await pbA.collection('instance_settings').getOne(settingsId);
      expect(after.telemetry_last_ping).toBe(lastBefore);
    });

    it('non-forced ping right after success is skipped (recent), no network', async () => {
      const before = received.length;
      const r = await postPing(PORT_A, false, pbA.authStore.token);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, skipped: 'recent' });
      expect(received.length).toBe(before);
    });

    it('telemetry_disabled opt-out skips forced pings', async () => {
      const list = await pbA.collection('instance_settings').getList(1, 1);
      await pbA.collection('instance_settings').update(list.items[0].id, { telemetry_disabled: true });
      const before = received.length;
      const r = await postPing(PORT_A, true, pbA.authStore.token);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, skipped: 'disabled' });
      expect(received.length).toBe(before);
    });

    it('opted back in but not configured -> not_configured', async () => {
      const list = await pbA.collection('instance_settings').getList(1, 1);
      await pbA.collection('instance_settings').update(list.items[0].id, {
        telemetry_disabled: false,
      });
      await pbA.collection('sites').delete(siteId);
      await pbA.collection('users').delete(regularUserId);
      const before = received.length;
      const r = await postPing(PORT_A, true, pbA.authStore.token);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, skipped: 'not_configured' });
      expect(received.length).toBe(before);
    });

    it('endpoint down -> ok:false with timestamp unchanged; restart -> 204', async () => {
      const site = await pbA.collection('sites').create(siteBody('A2'));
      expect(site.id).toBeTruthy();

      const list = await pbA.collection('instance_settings').getList(1, 1);
      const settingsId = list.items[0].id;
      const before = await pbA.collection('instance_settings').getOne(settingsId);
      const lastBefore = before.telemetry_last_ping;

      await stopMock();
      const down = await postPing(PORT_A, true, pbA.authStore.token);
      expect(down.status).toBe(200);
      expect(down.body.ok).toBe(false);

      const after = await pbA.collection('instance_settings').getOne(settingsId);
      expect(after.telemetry_last_ping).toBe(lastBefore);

      const recent = await postPing(PORT_A, false, pbA.authStore.token);
      expect(recent.status).toBe(200);
      expect(recent.body).toMatchObject({ ok: true, skipped: 'recent' });

      await startMock();
      const up = await postPing(PORT_A, true, pbA.authStore.token);
      expect(up.status).toBe(200);
      expect(up.body).toMatchObject({ ok: true, statusCode: 204 });
    });
  });

  describe('B — env kill switch', () => {
    it('forced ping is skipped with env, mock received nothing', async () => {
      received.length = 0;
      await pbB.collection('sites').create(siteBody('B'));
      const r = await postPing(PORT_B, true, pbB.authStore.token);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, skipped: 'env' });
      expect(received.length).toBe(0);
    });
  });

  describe('C — missing stamp envs', () => {
    it('falls back to dev / unknown / bare', async () => {
      received.length = 0;
      await pbC.collection('sites').create(siteBody('C'));
      const r = await postPing(PORT_C, true, pbC.authStore.token);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, statusCode: 204 });
      const last = received[received.length - 1];
      expect(last.version).toBe('dev');
      expect(last.build).toBe('unknown');
      expect(last.deployment).toBe('bare');
    });
  });
});
