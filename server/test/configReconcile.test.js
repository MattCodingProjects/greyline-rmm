import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

// Config delivery hardening. Two mechanisms keep an agent's config convergent:
//   1. Connect-time: the agent is always told its authoritative serverProfile
//      (object or null) on connect, so a reconnecting agent holding stale
//      in-memory state (e.g. isServer=true after the flag was cleared while it
//      was offline) is corrected immediately.
//   2. Heartbeat reconcile: a PATCH-time config_update emit is fire-and-forget
//      and is lost if the socket was flapping; the server re-pushes on the next
//      health_report when the desired config diverges from what the socket last
//      received, so a missed change self-heals within one heartbeat.

const AGENT_KEY = 'test-agent-key-cfgreconcile';

let serverMod;
let db;
let ioClient;
let port;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-cfgreconcile-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-cfgreconcile';
  process.env.AGENT_KEY = AGENT_KEY;
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');

  delete require.cache[require.resolve('../index.js')];
  serverMod = require('../index.js');
  ioClient = require('socket.io-client');

  await new Promise((resolve) => {
    serverMod.server.listen(0, '127.0.0.1', () => {
      port = serverMod.server.address().port;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise((r) => serverMod.server.close(r));
});

beforeEach(() => {
  db._resetForTests();
});

// Connect an agent socket and collect every config_update from creation, so
// the connect-time push is captured (the listener is attached before connect
// resolves). Returns { s, received }.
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

function disconnectAndWait(s) {
  return new Promise((resolve) => {
    s.on('disconnect', () => resolve());
    s.disconnect();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PROFILE = { isServer: true, watchedServices: ['Spooler'], eventLogScan: true, rebootCheck: true };

describe('connect-time config delivery', () => {
  it('tells a reconnecting agent its serverProfile is cleared (serverProfile: null)', async () => {
    // Device was a server, then the flag was cleared while it was offline.
    db.upsertClient({ id: 'cl-c1', name: 'c1', status: 'online' });
    db.updateClient('cl-c1', { serverProfile: PROFILE });
    db.updateClient('cl-c1', { serverProfile: null });

    const { s, received } = await connectAgent('cl-c1');
    await sleep(100); // let the connect-time push arrive

    const push = received.find((d) => 'serverProfile' in d);
    expect(push).toBeTruthy();
    expect(push.serverProfile).toBeNull();
    await disconnectAndWait(s);
  });

  it('sends the active serverProfile on connect when the device is flagged', async () => {
    db.upsertClient({ id: 'cl-c2', name: 'c2', status: 'online' });
    db.updateClient('cl-c2', { serverProfile: PROFILE });

    const { s, received } = await connectAgent('cl-c2');
    await sleep(100);

    const push = received.find((d) => d.serverProfile);
    expect(push).toBeTruthy();
    expect(push.serverProfile).toEqual(PROFILE);
    await disconnectAndWait(s);
  });
});

describe('config reconciliation on health_report', () => {
  it('re-pushes serverProfile after a missed update, on the next heartbeat', async () => {
    db.upsertClient({ id: 'cl-r1', name: 'r1', status: 'online' }); // no profile at connect
    const { s, received } = await connectAgent('cl-r1');
    await sleep(100);
    received.length = 0; // ignore connect-time push; watch only reconcile

    // Simulate a PATCH whose socket emit was lost: DB updated, no emit fired.
    db.updateClient('cl-r1', { serverProfile: PROFILE });

    s.emit('health_report', { cpu: 1, ram: 1, disk: 1 });
    await sleep(150);

    const push = received.find((d) => d.serverProfile);
    expect(push).toBeTruthy();
    expect(push.serverProfile).toEqual(PROFILE);
    await disconnectAndWait(s);
  });

  it('does NOT re-push when the config is unchanged (no heartbeat chatter)', async () => {
    db.upsertClient({ id: 'cl-r2', name: 'r2', status: 'online' });
    db.updateClient('cl-r2', { serverProfile: PROFILE });
    const { s, received } = await connectAgent('cl-r2');
    await sleep(100);
    received.length = 0;

    s.emit('health_report', { cpu: 1, ram: 1, disk: 1 });
    await sleep(150);
    s.emit('health_report', { cpu: 2, ram: 2, disk: 2 });
    await sleep(150);

    expect(received).toHaveLength(0);
    await disconnectAndWait(s);
  });

  it('re-pushes thresholds after a missed company assignment, on the next heartbeat', async () => {
    db.upsertClient({ id: 'cl-r4', name: 'r4', status: 'online' }); // no company at connect
    const { s, received } = await connectAgent('cl-r4');
    await sleep(100);
    received.length = 0;

    db.updateClient('cl-r4', { companyId: 'co-x' });

    s.emit('health_report', { cpu: 1, ram: 1, disk: 1 });
    await sleep(150);

    const push = received.find((d) => d.thresholds !== undefined);
    expect(push).toBeTruthy();
    expect(push.thresholds).toEqual(db.getMergedThresholds('co-x'));
    await disconnectAndWait(s);
  });

  it('re-pushes a cleared serverProfile (serverProfile: null) after a missed clear', async () => {
    db.upsertClient({ id: 'cl-r3', name: 'r3', status: 'online' });
    db.updateClient('cl-r3', { serverProfile: PROFILE });
    const { s, received } = await connectAgent('cl-r3');
    await sleep(100);
    received.length = 0;

    // Simulate a clear whose emit was lost.
    db.updateClient('cl-r3', { serverProfile: null });
    s.emit('health_report', { cpu: 1, ram: 1, disk: 1 });
    await sleep(150);

    const push = received.find((d) => 'serverProfile' in d);
    expect(push).toBeTruthy();
    expect(push.serverProfile).toBeNull();
    await disconnectAndWait(s);
  });
});
