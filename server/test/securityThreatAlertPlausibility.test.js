import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';
const require = createRequire(import.meta.url);

// Regression for pentest finding A1: the threat_alert handler forwards PSR-category
// (server/ransomware) signals to PSR/fixit with no check that the target device is
// even flagged for that monitoring. A forged/compromised agent could trigger PSR
// server-remediation (host isolation, service restart) against a device that isn't a
// server. Gate 'server'-category alerts on serverProfile.isServer.
let serverMod, db, ioClient, port;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-threatplaus-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-threatplaus';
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

describe('threat_alert server-category plausibility', () => {
  it('drops a forged server-category alert from a device that is NOT server-flagged', async () => {
    const token = issueAgentToken(db, 'not-a-server');
    const s = await connect('not-a-server', token);
    s.emit('threat_alert', { category: 'server', kind: 'service_down', service: 'W3SVC', severity: 'CRITICAL', detail: 'forged' });
    await wait(200);
    s.disconnect();
    expect(db.findOpenServerAlert('not-a-server', 'service_down', 'W3SVC')).toBeFalsy();
  });

  it('still accepts a server-category alert from a genuinely server-flagged device', async () => {
    const token = issueAgentToken(db, 'real-server');
    // First connect creates the client; then flag it as a server.
    const s0 = await connect('real-server', token);
    await wait(50);
    db.updateClient('real-server', { serverProfile: { isServer: true, watchedServices: ['W3SVC'] } });
    s0.emit('threat_alert', { category: 'server', kind: 'service_down', service: 'W3SVC', severity: 'CRITICAL', detail: 'real' });
    await wait(200);
    s0.disconnect();
    expect(db.findOpenServerAlert('real-server', 'service_down', 'W3SVC')).toBeTruthy();
  });
});
