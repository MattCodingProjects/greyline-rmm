// Verify that per-client backup credentials are delivered to the agent via
// config_update but NEVER stored on the client record, in client_list, or
// in getClient output. Three CRITICAL invariants tested here:
//   1. Credentials delivered to the agent socket only when backupProfile.enabled.
//   2. Credentials NEVER on the client record / getClient / getAllClients output.
//   3. The reconcile fingerprint excludes credentials (creds change never churns reconcile).

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';
const require = createRequire(import.meta.url);

const AGENT_KEY = 'test-agent-key-bakcredsdelivery';
const FAKE_CREDS = { repoUrl: 's3:r2/cl-1', resticPassword: 'super-secret-pw', r2KeyId: 'AKID', r2Secret: 'RSECRET' };
const SECRET_STRINGS = ['super-secret-pw', 'AKID', 'RSECRET'];

let serverMod, app, db, ioClient, port, adminCookie, secretsFile;

beforeAll(async () => {
  // Write the secrets file BEFORE requiring index.js so the module loads it.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-bakcreds-'));
  secretsFile = path.join(tmp, 'backup-secrets.json');
  fs.writeFileSync(secretsFile, JSON.stringify({ 'cl-1': FAKE_CREDS }));
  process.env.BACKUP_SECRETS_FILE = secretsFile;

  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-bakcreds';
  process.env.AGENT_KEY = AGENT_KEY;
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  // Clear all relevant module caches so env changes take effect.
  for (const m of ['../db.js', '../auth.js', '../backupSecrets.js', '../routes/clients.js', '../index.js']) {
    delete require.cache[require.resolve(m)];
  }

  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('correct-horse-admin1'), role: 'admin' });

  serverMod = require('../index.js');
  app = serverMod.app;
  ioClient = require('socket.io-client');

  await new Promise((r) => serverMod.server.listen(0, '127.0.0.1', () => { port = serverMod.server.address().port; r(); }));
  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
});

afterAll(async () => { await new Promise((r) => serverMod.server.close(r)); });
beforeEach(() => { db._resetForTests(); db.upsertClient({ id: 'cl-1', name: 'dev-1', status: 'online' }); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VALID_BP = { enabled: true, level: 'data', paths: ['C:/Users'], schedule: 'daily', retention: { daily: 30, weekly: 12, monthly: 12 } };

function connectAgent(clientId) {
  const token = issueAgentToken(db, clientId);
  return new Promise((resolve, reject) => {
    const received = [];
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'agent', clientId },
      auth: { token },
      reconnection: false,
      timeout: 1500,
    });
    s.on('config_update', (d) => received.push(d));
    s.on('connect', () => resolve({ s, received }));
    s.on('connect_error', (e) => reject(new Error(e.message)));
  });
}

describe('backup credential delivery', () => {
  it('delivers backupCredentials to agent via PATCH when backup is enabled', async () => {
    const { s, received } = await connectAgent('cl-1');
    await sleep(100); received.length = 0;

    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: VALID_BP });
    await sleep(150);

    const push = received.find((d) => d.backupProfile !== undefined);
    expect(push).toBeTruthy();
    expect(push.backupProfile.enabled).toBe(true);
    expect(push.backupCredentials).toEqual(FAKE_CREDS);
    s.disconnect();
  });

  it('delivers backupCredentials on connect when backup is already enabled', async () => {
    db.updateClient('cl-1', { backupProfile: { ...VALID_BP, repoId: 'cl-1' } });

    const { s, received } = await connectAgent('cl-1');
    await sleep(100);

    const push = received.find((d) => d.backupProfile !== undefined);
    expect(push).toBeTruthy();
    expect(push.backupProfile.enabled).toBe(true);
    expect(push.backupCredentials).toEqual(FAKE_CREDS);
    s.disconnect();
  });

  it('does NOT include backupCredentials when backup is disabled', async () => {
    const disabledBP = { ...VALID_BP, enabled: false };
    const { s, received } = await connectAgent('cl-1');
    await sleep(100); received.length = 0;

    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: disabledBP });
    await sleep(150);

    const push = received.find((d) => d.backupProfile !== undefined);
    expect(push).toBeTruthy();
    expect(push.backupCredentials).toBeUndefined();
    s.disconnect();
  });

  it('delivers backupCredentials via heartbeat reconcile when backup is enabled', async () => {
    // Simulate a PATCH whose socket emit was lost: DB updated directly, no emit fired.
    db.updateClient('cl-1', { backupProfile: { ...VALID_BP, repoId: 'cl-1' } });

    const { s, received } = await connectAgent('cl-1');
    await sleep(100);
    // Connect-time push already includes creds. Clear and simulate a scenario
    // where we're checking reconcile carries creds too (toggle off, then on in DB).
    received.length = 0;

    // Reconcile fires when DB config diverges from what socket last received.
    // Force divergence: update a field that changes the fingerprint.
    db.updateClient('cl-1', { backupProfile: { ...VALID_BP, repoId: 'cl-1', schedule: 'weekly' } });
    s.emit('health_report', { cpu: 1, ram: 1, disk: 1 });
    await sleep(150);

    const push = received.find((d) => d.backupProfile !== undefined);
    expect(push).toBeTruthy();
    expect(push.backupCredentials).toEqual(FAKE_CREDS);
    s.disconnect();
  });

  it('NEVER stores credentials on the client record (getClient / getAllClients)', async () => {
    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: VALID_BP });

    const record = JSON.stringify(db.getClient('cl-1'));
    const allClients = JSON.stringify(db.getAllClients());

    for (const secret of SECRET_STRINGS) {
      expect(record).not.toContain(secret);
      expect(allClients).not.toContain(secret);
    }
  });

  it('NEVER includes credentials in client_list broadcast or PATCH response', async () => {
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: VALID_BP });
    const body = JSON.stringify(res.body);
    for (const secret of SECRET_STRINGS) {
      expect(body).not.toContain(secret);
    }
  });

  it('never broadcasts credentials in client_list to dashboards', async () => {
    const lists = [];
    const dash = await new Promise((resolve, reject) => {
      const s = ioClient.io(`http://127.0.0.1:${port}`, {
        transports: ['websocket'],
        query: { type: 'dashboard' },
        extraHeaders: { cookie: adminCookie },
        reconnection: false,
        timeout: 2000,
      });
      s.on('connect', () => resolve(s));
      s.on('connect_error', (e) => reject(new Error(e.message)));
    });
    dash.on('client_list', (l) => lists.push(l));
    await sleep(100);

    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: { ...VALID_BP } });
    await sleep(150);

    const blob = JSON.stringify(lists);
    for (const secret of SECRET_STRINGS) {
      expect(blob).not.toContain(secret);
    }
    dash.disconnect();
  });

  it('creds rotation does NOT cause reconcile churn (fingerprint excludes creds)', async () => {
    db.updateClient('cl-1', { backupProfile: { ...VALID_BP, repoId: 'cl-1' } });

    const { s, received } = await connectAgent('cl-1');
    await sleep(100);
    received.length = 0;

    // Simulate creds rotation: rewrite the secrets file with new creds.
    const newCreds = { ...FAKE_CREDS, resticPassword: 'rotated-pw' };
    fs.writeFileSync(secretsFile, JSON.stringify({ 'cl-1': newCreds }));
    // Reset the module cache so it picks up the new file.
    require('../backupSecrets.js')._resetForTests();

    // Heartbeat: DB config is unchanged, so fingerprint matches — no reconcile push.
    s.emit('health_report', { cpu: 1, ram: 1, disk: 1 });
    await sleep(150);

    // No config_update should have fired (fingerprint excludes creds).
    expect(received).toHaveLength(0);

    // Restore for other tests.
    fs.writeFileSync(secretsFile, JSON.stringify({ 'cl-1': FAKE_CREDS }));
    require('../backupSecrets.js')._resetForTests();
    s.disconnect();
  });
});
