import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

let serverMod;
let ioClient;
let port;
let db;
const AGENT_KEY = 'legacy-key-autodispatch';

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-autodispatch-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-autodispatch';
  process.env.AGENT_KEY = AGENT_KEY;
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../index.js')];
  serverMod = require('../index.js');
  db = require('../db.js');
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

// Connect an agent and resolve with the live socket once connected.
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

function countDispatched(clientId) {
  return db.getRecentActions({ clientId, type: 'list_installed_apps', limit: 200 }).length;
}

describe('list_installed_apps auto-dispatch latch', () => {
  it('dispatches once on first connect', async () => {
    const s = await connectAgent('c-fresh');
    await sleep(150);
    expect(countDispatched('c-fresh')).toBe(1);
    await disconnectAndWait(s);
  });

  it('does NOT re-dispatch on reconnect even when no snapshot was ever stored (error case)', async () => {
    const s1 = await connectAgent('c-storm');
    await sleep(150);
    expect(countDispatched('c-storm')).toBe(1);
    await disconnectAndWait(s1);

    // Reconnect without ever having returned a successful inventory snapshot.
    const s2 = await connectAgent('c-storm');
    await sleep(150);
    expect(countDispatched('c-storm')).toBe(1);
    await disconnectAndWait(s2);
  });

  it('does NOT auto-dispatch when the env backstop halt is engaged', async () => {
    process.env.GREYLINE_DISPATCH_HALT = '1';
    try {
      const s = await connectAgent('c-env-halt');
      await sleep(150);
      expect(countDispatched('c-env-halt')).toBe(0);
      await disconnectAndWait(s);
    } finally {
      delete process.env.GREYLINE_DISPATCH_HALT;
    }
  });
});
