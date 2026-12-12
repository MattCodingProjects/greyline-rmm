// threatAlertClientId.test.js
//
// A threat_alert is attributed to the SERVER-authenticated clientId of the
// emitting socket. A compromised/forged agent must not be able to override the
// stored client_id (or timestamp) by including those keys in the payload — the
// alert insert spreads agent-supplied data, so server-authoritative fields must
// win. Otherwise device A could file alerts (and drive PSR/fixit routing)
// attributed to device B.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

const AGENT_KEY = 'test-agent-key-spoof';
const ATTACKER = 'c-attacker';
const VICTIM = 'c-victim';

let serverMod, db, ioClient, port;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-spoof-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-spoof';
  process.env.AGENT_KEY = AGENT_KEY;
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  db.upsertClient({ id: ATTACKER, name: 'Attacker', status: 'online' });
  db.upsertClient({ id: VICTIM, name: 'Victim', status: 'online' });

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

function connectAgent(clientId) {
  const token = issueAgentToken(db, clientId);
  return new Promise((resolve, reject) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'agent', clientId },
      auth: { token },
      reconnection: false,
      timeout: 2000,
    });
    s.on('connect', () => resolve(s));
    s.on('connect_error', (e) => reject(new Error(e.message)));
  });
}

describe('threat_alert client_id attribution', () => {
  it('attributes a forged-client_id alert to the emitting agent, not the spoofed target', async () => {
    const s = await connectAgent(ATTACKER);

    s.emit('threat_alert', {
      client_id: VICTIM, // forged — must be ignored
      type: 'high_cpu', severity: 'high', title: 'pwned', message: 'x',
    });
    await sleep(200);

    const victimAlerts = db.getAlerts(100).filter((a) => a.client_id === VICTIM);
    const attackerAlerts = db.getAlerts(100).filter((a) => a.client_id === ATTACKER);

    expect(victimAlerts.length).toBe(0);
    expect(attackerAlerts.length).toBe(1);
    expect(attackerAlerts[0].title).toBe('pwned');

    s.disconnect();
  });
});
