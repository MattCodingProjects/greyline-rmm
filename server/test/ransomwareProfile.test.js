import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';
const require = createRequire(import.meta.url);

const AGENT_KEY = 'test-agent-key-rwprofile';
let serverMod, app, db, ioClient, port, adminCookie;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-rwprofile-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-rwprofile';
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

const VALID = { enabled: false, paths: ['C:/Users'], threshold: 30 };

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

describe('PATCH /api/clients/:id ransomwareProfile', () => {
  it('accepts a valid profile and normalizes', async () => {
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ ransomwareProfile: VALID });
    expect(res.status).toBe(200);
    expect(res.body.ransomwareProfile).toEqual({ enabled: false, paths: ['C:/Users'], threshold: 30 });
    expect(db.getClient('cl-1').ransomwareProfile.enabled).toBe(false);
  });
  it('defaults enabled to true and threshold to 50 when omitted', async () => {
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ ransomwareProfile: { paths: ['C:/Users'] } });
    expect(res.status).toBe(200);
    expect(res.body.ransomwareProfile.enabled).toBe(true);
    expect(res.body.ransomwareProfile.threshold).toBe(50);
  });
  it('clears with null', async () => {
    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ ransomwareProfile: VALID });
    const res = await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ ransomwareProfile: null });
    expect(res.body.ransomwareProfile).toBeNull();
  });
  it('rejects >100 paths, bad path chars, and .. traversal', async () => {
    expect((await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ ransomwareProfile: { paths: Array.from({length:101},(_,i)=>`C:/p${i}`) } })).status).toBe(400);
    expect((await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ ransomwareProfile: { paths: ['bad\x01'] } })).status).toBe(400);
    expect((await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ ransomwareProfile: { paths: ['C:/a/../b'] } })).status).toBe(400);
  });
  it('delivers ransomwareProfile to a live agent on PATCH', async () => {
    const s = await connectAgent('cl-1');
    const received = []; s.on('config_update', d => received.push(d));
    await sleep(100); received.length = 0;
    await request(app).patch('/api/clients/cl-1').set('Cookie', adminCookie).send({ ransomwareProfile: VALID });
    await sleep(150);
    expect(received.find(d => d.ransomwareProfile !== undefined)).toBeTruthy();
    await disconnectAndWait(s);
  });
});
