import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

// SP2 signal bridge — serverProfile persistence on devices + server-alert
// dedup/resolve helpers keyed by stable identity (clientId, kind, service).

const AGENT_KEY = 'test-agent-key-serverprofile';

let serverMod;
let app;
let db;
let ioClient;
let port;
let adminCookie;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-serverprofile-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-serverprofile';
  process.env.AGENT_KEY = AGENT_KEY;
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('correct-horse-admin1'), role: 'admin' });

  delete require.cache[require.resolve('../index.js')];
  serverMod = require('../index.js');
  app = serverMod.app;
  ioClient = require('socket.io-client');

  await new Promise((resolve) => {
    serverMod.server.listen(0, '127.0.0.1', () => {
      port = serverMod.server.address().port;
      resolve();
    });
  });

  adminCookie = (await request(app).post('/api/auth/login')
    .send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
});

afterAll(async () => {
  await new Promise((r) => serverMod.server.close(r));
});

beforeEach(() => {
  db._resetForTests(); // keeps users (and thus the admin session) intact
  db.upsertClient({ id: 'cl-1', name: 'dev-1', status: 'online' });
});

// Connect a live agent socket with its bound per-agent token and resolve once connected.
function connectAgent(clientId) {
  const token = issueAgentToken(db, clientId);
  return new Promise((resolve, reject) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'agent', clientId },
      auth: { token },
      reconnection: false,
      timeout: 1500,
    });
    s.on('connect', () => resolve(s));
    s.on('connect_error', (e) => reject(new Error(e.message)));
  });
}

function disconnectAndWait(s) {
  return new Promise((resolve) => {
    s.on('disconnect', () => resolve());
    s.disconnect();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── db helpers ──────────────────────────────────────────────────────────────

describe('findOpenServerAlert', () => {
  it('matches an open server alert by client + kind + service', () => {
    const a = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down',
      service: 'Spooler', severity: 'CRITICAL', timestamp: 1000,
    });
    expect(db.findOpenServerAlert('cl-1', 'service_down', 'Spooler')?.id).toBe(a.id);
  });

  it('compares service null-safely: no-service alert matches no-service query', () => {
    const a = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'reboot_pending',
      severity: 'WARNING', timestamp: 1000,
    });
    expect(db.findOpenServerAlert('cl-1', 'reboot_pending', undefined)?.id).toBe(a.id);
    expect(db.findOpenServerAlert('cl-1', 'reboot_pending', null)?.id).toBe(a.id);
  });

  it('returns null on wrong client, kind, or service', () => {
    db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down',
      service: 'Spooler', severity: 'CRITICAL', timestamp: 1000,
    });
    expect(db.findOpenServerAlert('cl-other', 'service_down', 'Spooler')).toBeNull();
    expect(db.findOpenServerAlert('cl-1', 'reboot_pending', 'Spooler')).toBeNull();
    expect(db.findOpenServerAlert('cl-1', 'service_down', 'sshd')).toBeNull();
    expect(db.findOpenServerAlert('cl-1', 'service_down', null)).toBeNull();
  });

  it('does not match resolved alerts', () => {
    const a = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down',
      service: 'Spooler', severity: 'CRITICAL', timestamp: 1000,
    });
    db.resolveAlert(a.id);
    expect(db.findOpenServerAlert('cl-1', 'service_down', 'Spooler')).toBeNull();
  });

  it('never matches non-server alerts (no category)', () => {
    db.insertAlert({
      client_id: 'cl-1', kind: 'service_down', service: 'Spooler',
      type: 'cpu', severity: 'WARNING', timestamp: 1000,
    });
    expect(db.findOpenServerAlert('cl-1', 'service_down', 'Spooler')).toBeNull();
  });
});

describe('resolveServerAlert', () => {
  it('resolves the matching open alert and returns it', () => {
    const a = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down',
      service: 'Spooler', severity: 'CRITICAL', timestamp: 1000,
    });
    const resolved = db.resolveServerAlert('cl-1', 'service_down', 'Spooler');
    expect(resolved.id).toBe(a.id);
    expect(resolved.resolved).toBe(true);
    expect(resolved.resolved_at).toBeTypeOf('number');
    expect(db.getAlertById(a.id).resolved).toBe(true);
  });

  it('returns null when no match, and is idempotent on a second call', () => {
    expect(db.resolveServerAlert('cl-1', 'service_down', 'Spooler')).toBeNull();
    db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down',
      service: 'Spooler', severity: 'CRITICAL', timestamp: 1000,
    });
    expect(db.resolveServerAlert('cl-1', 'service_down', 'Spooler')).not.toBeNull();
    expect(db.resolveServerAlert('cl-1', 'service_down', 'Spooler')).toBeNull();
  });
});

describe('updateClient serverProfile persistence', () => {
  it('persists serverProfile and getClient returns it', () => {
    const profile = { isServer: true, watchedServices: ['Spooler'], eventLogScan: true, rebootCheck: true };
    db.updateClient('cl-1', { serverProfile: profile });
    expect(db.getClient('cl-1').serverProfile).toEqual(profile);
  });
});

// ── HTTP PATCH /api/clients/:id ─────────────────────────────────────────────

describe('PATCH /api/clients/:id serverProfile', () => {
  it('accepts a valid profile and normalizes it (omitted booleans default true)', async () => {
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: { isServer: true, watchedServices: ['Spooler', 'com.example.d'], eventLogScan: false } });
    expect(res.status).toBe(200);
    const expected = {
      isServer: true,
      watchedServices: ['Spooler', 'com.example.d'],
      eventLogScan: false,
      rebootCheck: true,
    };
    expect(res.body.serverProfile).toEqual(expected);
    expect(db.getClient('cl-1').serverProfile).toEqual(expected);
  });

  it('clears the profile with serverProfile: null', async () => {
    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: { isServer: true, watchedServices: [] } });
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: null });
    expect(res.status).toBe(200);
    expect(res.body.serverProfile).toBeNull();
    expect(db.getClient('cl-1').serverProfile).toBeNull();
  });

  it('rejects a non-object serverProfile (string, array)', async () => {
    for (const bad of ['yes', ['Spooler']]) {
      const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
        .send({ serverProfile: bad });
      expect(res.status).toBe(400);
    }
  });

  it('rejects watchedServices that is not an array or has > 50 entries', async () => {
    const notArray = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: { isServer: true, watchedServices: 'Spooler' } });
    expect(notArray.status).toBe(400);

    const tooMany = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: { isServer: true, watchedServices: Array.from({ length: 51 }, (_, i) => `svc${i}`) } });
    expect(tooMany.status).toBe(400);
  });

  it('rejects empty/whitespace-control or non-string watchedServices entries', async () => {
    for (const badEntry of ['', '\t\n', 42]) {
      const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
        .send({ serverProfile: { isServer: true, watchedServices: ['ok', badEntry] } });
      expect(res.status).toBe(400);
    }
  });

  it('rejects space-only watchedServices entries (["   "] → 400)', async () => {
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: { isServer: true, watchedServices: ['   '] } });
    expect(res.status).toBe(400);
  });

  it('trims trailing spaces from watchedServices entries ("Spooler " stored as "Spooler")', async () => {
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: { isServer: true, watchedServices: ['Spooler '] } });
    expect(res.status).toBe(200);
    expect(res.body.serverProfile.watchedServices).toEqual(['Spooler']);
    expect(db.getClient('cl-1').serverProfile.watchedServices).toEqual(['Spooler']);
  });

  it('rejects watchedServices entries with an interior space ("My Service" → 400)', async () => {
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: { isServer: true, watchedServices: ['My Service'] } });
    expect(res.status).toBe(400);
  });

  it('accepts dotted/underscore/dash watchedServices names (launchd labels etc.)', async () => {
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: { isServer: true, watchedServices: ['com.example.daemon', 'Spooler', 'my-svc_1'] } });
    expect(res.status).toBe(200);
    expect(res.body.serverProfile.watchedServices).toEqual(['com.example.daemon', 'Spooler', 'my-svc_1']);
  });

  it('sanitizes entries: control chars stripped, capped at 64 chars', async () => {
    const long = 'a'.repeat(80);
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: { isServer: true, watchedServices: ['Spo\x01oler', long] } });
    expect(res.status).toBe(200);
    expect(res.body.serverProfile.watchedServices).toEqual(['Spooler', 'a'.repeat(64)]);
  });

  it('pushes config_update {serverProfile} to the live agent room on PATCH', async () => {
    const s = await connectAgent('cl-1');
    const received = [];
    s.on('config_update', (data) => received.push(data));
    await sleep(100); // capture and discard the connect-time push before recording
    received.length = 0;

    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ serverProfile: { isServer: true, watchedServices: ['Spooler'], eventLogScan: false } });
    expect(res.status).toBe(200);
    await sleep(150);

    const push = received.find((d) => d.serverProfile !== undefined);
    expect(push).toBeTruthy();
    expect(push.serverProfile).toEqual({
      isServer: true,
      watchedServices: ['Spooler'],
      eventLogScan: false,
      rebootCheck: true,
    });
    await disconnectAndWait(s);
  });

  it('does NOT push a serverProfile config_update when PATCH omits serverProfile', async () => {
    const s = await connectAgent('cl-1');
    const received = [];
    s.on('config_update', (data) => received.push(data));
    await sleep(100); // capture and discard the connect-time push before recording
    received.length = 0;

    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ name: 'renamed-dev' });
    expect(res.status).toBe(200);
    await sleep(150);

    expect(received.find((d) => d.serverProfile !== undefined)).toBeUndefined();
    await disconnectAndWait(s);
  });
});

// ── resolveServerAlert: duplicate zombie fix ─────────────────────────────────

describe('resolveServerAlert dedup', () => {
  it('resolves ALL open matching alerts (no zombie duplicates)', () => {
    // Insert two open server alerts with identical identity (invariant violation scenario)
    const a1 = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down',
      service: 'Spooler', severity: 'CRITICAL', timestamp: 1000,
    });
    const a2 = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down',
      service: 'Spooler', severity: 'CRITICAL', timestamp: 1001,
    });
    const resolved = db.resolveServerAlert('cl-1', 'service_down', 'Spooler');
    // Returns non-null (the first one resolved)
    expect(resolved).not.toBeNull();
    // Both are resolved
    expect(db.getAlertById(a1.id).resolved).toBe(true);
    expect(db.getAlertById(a2.id).resolved).toBe(true);
    // Subsequent call returns null (no open alerts remain)
    expect(db.resolveServerAlert('cl-1', 'service_down', 'Spooler')).toBeNull();
  });
});

// ── Audit detail for serverProfile PATCH ────────────────────────────────────

describe('PATCH /api/clients/:id audit detail', () => {
  it('includes serverProfile summary in the audit detail string', async () => {
    const tmp = require('node:os').tmpdir();
    const auditFile = require('node:path').join(
      require('node:fs').mkdtempSync(require('node:path').join(tmp, 'greyline-audit-sp-')),
      'audit.log',
    );
    process.env.AUDIT_LOG_FILE = auditFile;
    try {
      const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
        .send({ serverProfile: { isServer: true, watchedServices: ['Spooler', 'sshd'] } });
      expect(res.status).toBe(200);
      // Wait for the async appendFile to complete
      await sleep(100);
      const lines = require('node:fs').readFileSync(auditFile, 'utf8').trim().split('\n').filter(Boolean);
      const entry = lines.map(JSON.parse).find(e => e.action === 'client.update');
      expect(entry).toBeTruthy();
      expect(entry.detail).toContain('serverProfile=on(2 services)');
    } finally {
      delete process.env.AUDIT_LOG_FILE;
    }
  });
});

// ── Scoped-user authorization policy for PATCH serverProfile ─────────────────

describe('PATCH serverProfile scoped-user authorization', () => {
  let scopedCookie;
  // Use a stable string as company ID — scope.js checks client.companyId
  // against user.companyIds directly; no company object needs to exist.
  const CO_SP_ID = 'co-sp-test-fixed';

  beforeAll(async () => {
    const { hashPassword } = require('../auth.js');
    // User persists across _resetForTests (users are kept); devices are
    // recreated in the nested beforeEach below.
    db.createUser({
      email: 'op-sp@x.com',
      passwordHash: await hashPassword('correct-horse-opsp1'),
      role: 'operator',
      companyIds: [CO_SP_ID],
    });
    scopedCookie = (await request(app).post('/api/auth/login')
      .send({ email: 'op-sp@x.com', password: 'correct-horse-opsp1' })).headers['set-cookie'][0];
  });

  beforeEach(() => {
    // Recreate test devices after the outer beforeEach (_resetForTests) wipes clients.
    db.upsertClient({ id: 'cl-sp-a', name: 'acme-sp-1', companyId: CO_SP_ID, status: 'online' });
    db.upsertClient({ id: 'cl-sp-b', name: 'other-sp-1', status: 'online' }); // no companyId — out of scope
  });

  it('non-admin scoped user can PATCH serverProfile on an in-scope device (200)', async () => {
    const res = await request(app).patch('/api/clients/cl-sp-a').set('Cookie', scopedCookie)
      .send({ serverProfile: { isServer: true, watchedServices: ['Spooler'] } });
    expect(res.status).toBe(200);
  });

  it('non-admin scoped user gets 404 on an out-of-scope device', async () => {
    const res = await request(app).patch('/api/clients/cl-sp-b').set('Cookie', scopedCookie)
      .send({ serverProfile: { isServer: true, watchedServices: ['Spooler'] } });
    expect(res.status).toBe(404);
  });
});
