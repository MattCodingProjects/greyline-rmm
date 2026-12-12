import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';
const require = createRequire(import.meta.url);

const AGENT_KEY = 'test-agent-key-backupprofile';
let serverMod, app, db, ioClient, port, adminCookie;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-backupprofile-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-backupprofile';
  process.env.AGENT_KEY = AGENT_KEY; process.env.PORT = '0'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')]; delete require.cache[require.resolve('../auth.js')];
  delete require.cache[require.resolve('../routes/clients.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('correct-horse-admin1'), role: 'admin' });
  delete require.cache[require.resolve('../index.js')];
  serverMod = require('../index.js'); app = serverMod.app; ioClient = require('socket.io-client');
  await new Promise((r) => serverMod.server.listen(0, '127.0.0.1', () => { port = serverMod.server.address().port; r(); }));
  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
});
afterAll(async () => { await new Promise((r) => serverMod.server.close(r)); });
beforeEach(() => { db._resetForTests(); db.upsertClient({ id: 'cl-1', name: 'dev-1', status: 'online' }); });

const VALID = { enabled: true, level: 'data', paths: ['C:/Users', 'D:/data'], schedule: 'daily', retention: { daily: 30, weekly: 12, monthly: 12 }, repoId: 'cl-1' };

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
  return new Promise((resolve) => { s.on('disconnect', () => resolve()); s.disconnect(); });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('PATCH /api/clients/:id backupProfile', () => {
  it('accepts a valid profile and normalizes booleans/defaults', async () => {
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: VALID });
    expect(res.status).toBe(200);
    expect(res.body.backupProfile).toEqual({ enabled: true, level: 'data', paths: ['C:/Users', 'D:/data'], schedule: 'daily', retention: { daily: 30, weekly: 12, monthly: 12 }, repoId: 'cl-1' });
    expect(db.getClient('cl-1').backupProfile.enabled).toBe(true);
  });
  it('defaults repoId to the client id when omitted', async () => {
    const { repoId, ...noRepo } = VALID;
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: noRepo });
    expect(res.status).toBe(200);
    expect(res.body.backupProfile.repoId).toBe('cl-1');
  });
  it('clears with backupProfile: null', async () => {
    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: VALID });
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: null });
    expect(res.status).toBe(200); expect(res.body.backupProfile).toBeNull();
  });
  it('rejects level other than data, >100 paths, and bad path chars', async () => {
    expect((await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: { ...VALID, level: 'image' } })).status).toBe(400);
    expect((await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: { ...VALID, paths: Array.from({length:101},(_,i)=>`C:/p${i}`) } })).status).toBe(400);
    expect((await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: { ...VALID, paths: ['C:/ok', 'bad\x01path'] } })).status).toBe(400);
  });
  it('rejects paths containing .. traversal segments', async () => {
    for (const bad of ['C:/ok/../etc', '../escape', 'C:/a/..']) {
      const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
        .send({ backupProfile: { ...VALID, paths: ['C:/Users', bad] } });
      expect(res.status).toBe(400);
    }
  });
  it('does NOT leak secrets: response carries no credential fields', async () => {
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: VALID });
    expect(JSON.stringify(res.body)).not.toMatch(/resticPassword|r2Secret|r2KeyId/);
  });
  it('delivers backupProfile to a live agent via config_update on PATCH', async () => {
    const token = issueAgentToken(db, 'cl-1');
    const s = await new Promise((resolve, reject) => {
      const sock = ioClient.io(`http://127.0.0.1:${port}`, { transports: ['websocket'], query: { type: 'agent', clientId: 'cl-1' }, auth: { token }, reconnection: false, timeout: 1500 });
      const received = [];
      sock.on('config_update', (d) => received.push(d));
      sock.on('connect', () => resolve({ sock, received }));
      sock.on('connect_error', (e) => reject(new Error(e.message)));
    });
    await new Promise(r => setTimeout(r, 100)); s.received.length = 0;
    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: VALID });
    await new Promise(r => setTimeout(r, 150));
    const push = s.received.find((d) => d.backupProfile !== undefined);
    expect(push).toBeTruthy();
    expect(push.backupProfile.enabled).toBe(true);
    s.sock.disconnect();
  });
});

describe('backupProfile disable/clear resolves open backup alerts', () => {
  it('resolves open backup alerts when the profile is disabled via PATCH', async () => {
    const s = await connectAgent('cl-1');
    s.emit('backup_result', { status: 'failed', kind: 'backup', error: 'x' });
    await sleep(150);
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).not.toBeNull();

    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie)
      .send({ backupProfile: { enabled: false, level: 'data', paths: ['C:/x'], schedule: 'daily', retention: { daily: 30, weekly: 12, monthly: 12 }, repoId: 'cl-1' } });
    await sleep(150);
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).toBeNull();
    await disconnectAndWait(s);
  });

  it('resolves open backup alerts when the profile is cleared (null) via PATCH', async () => {
    const s = await connectAgent('cl-1');
    s.emit('backup_result', { status: 'failed', kind: 'backup', error: 'x' });
    await sleep(150);
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).not.toBeNull();

    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ backupProfile: null });
    await sleep(150);
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).toBeNull();
    await disconnectAndWait(s);
  });
});
