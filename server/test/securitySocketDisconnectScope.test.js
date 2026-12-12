import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';
const require = createRequire(import.meta.url);

// Regression for pentest finding A4: the disconnect handler unconditionally flips
// the shared client status to 'offline', unscoped to which socket disconnected. A
// rogue (or a transient reconnect) socket's disconnect could pin a still-connected
// real device 'offline', blocking legit remote-action dispatch (POST /api/actions
// returns 409 for offline clients). A device must stay 'online' while ANY of its
// sockets is connected.
let serverMod, db, ioClient, port;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-sockdisc-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-sockdisc';
  process.env.AGENT_KEY = 'legacy-agent-key';
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../index.js')];
  serverMod = require('../index.js');
  db = require('../db.js');
  ioClient = require('socket.io-client');
  await new Promise((resolve) => serverMod.server.listen(0, '127.0.0.1', () => {
    port = serverMod.server.address().port;
    resolve();
  }));
});
afterAll(async () => { await new Promise((r) => serverMod.server.close(r)); });

function connect(clientId, token) {
  const s = ioClient(`http://127.0.0.1:${port}`, {
    query: { type: 'agent', clientId }, auth: { token }, transports: ['websocket'], reconnection: false,
  });
  return new Promise((resolve, reject) => { s.on('connect', () => resolve(s)); s.on('connect_error', reject); });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe('disconnect status is scoped to the last live socket', () => {
  it('device stays online when a second socket disconnects while the first remains', async () => {
    const token = issueAgentToken(db, 'dev-1'); // same token, two concurrent sockets (reconnect race / rogue)
    const a = await connect('dev-1', token);
    const b = await connect('dev-1', token);
    await wait(80);
    expect(db.getClient('dev-1').status).toBe('online');

    b.disconnect();
    await wait(150);
    // 'a' is still connected — device must remain online.
    expect(db.getClient('dev-1').status).toBe('online');

    a.disconnect();
    await wait(150);
    // now no sockets remain — offline is correct.
    expect(db.getClient('dev-1').status).toBe('offline');
  });
});
