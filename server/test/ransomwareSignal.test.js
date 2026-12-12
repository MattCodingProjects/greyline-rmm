import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

// SP-3 Task 5 — route category:"ransomware" threat_alert signals to PSR using the
// shared server-signal open/dedup/resolve + staleness machinery (PSR_CATEGORIES).

const AGENT_KEY = 'test-agent-key-rwsignal';

let serverMod;
let db;
let ioClient;
let port;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-rwsignal-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-rwsignal';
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
  db.upsertClient({ id: 'cl-1', name: 'dev-1', status: 'online' });
});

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

const CANARY = {
  severity: 'CRITICAL', type: 'ransomware_canary', category: 'ransomware',
  kind: 'ransomware_canary', title: 'Canary tripped', detail: 'x', status: 'firing',
};

describe('ransomware signal routing', () => {
  it('opens a ransomware alert and dedups on refire', async () => {
    const s = await connectAgent('cl-1');
    s.emit('threat_alert', { ...CANARY });
    await sleep(150);
    const open = db.findOpenServerAlert('cl-1', 'ransomware_canary', null);
    expect(open).not.toBeNull();
    // refire → no second open alert (a single resolve clears it completely)
    s.emit('threat_alert', { ...CANARY });
    await sleep(150);
    const firstResolved = db.resolveServerAlert('cl-1', 'ransomware_canary', null);
    expect(firstResolved).not.toBeNull();
    expect(db.findOpenServerAlert('cl-1', 'ransomware_canary', null)).toBeNull();
    await disconnectAndWait(s);
  });

  it('resolves on a resolved signal', async () => {
    const s = await connectAgent('cl-1');
    s.emit('threat_alert', { ...CANARY });
    await sleep(120);
    s.emit('threat_alert', { ...CANARY, status: 'resolved' });
    await sleep(150);
    expect(db.findOpenServerAlert('cl-1', 'ransomware_canary', null)).toBeNull();
    await disconnectAndWait(s);
  });

  it('ransomware alerts survive the staleness sweep', async () => {
    const s = await connectAgent('cl-1');
    s.emit('threat_alert', { ...CANARY });
    await sleep(150);
    const a = db.findOpenServerAlert('cl-1', 'ransomware_canary', null);
    expect(a).not.toBeNull();
    a.last_firing_at = 1; // age far past the staleness window
    serverMod.reapStaleServerAlerts(() => Date.now());
    expect(db.findOpenServerAlert('cl-1', 'ransomware_canary', null)).not.toBeNull();
    await disconnectAndWait(s);
  });
});
