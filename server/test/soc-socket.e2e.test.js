// server/test/soc-socket.e2e.test.js
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let serverMod, ioClient, port, db;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-socsock-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-socsock';
  process.env.AGENT_KEY = 'legacy-key';
  process.env.PORT = '0'; process.env.NODE_ENV = 'test'; process.env.LLM_API_KEY = '';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../index.js')];
  serverMod = require('../index.js');
  db = require('../db.js');
  ioClient = require('socket.io-client');
  await new Promise((resolve) => { serverMod.server.listen(0, '127.0.0.1', () => { port = serverMod.server.address().port; resolve(); }); });
});
afterAll(async () => { await new Promise((r) => serverMod.server.close(r)); });

it('a CRITICAL threat_alert over the socket becomes an incident', async () => {
  const { generateAgentToken, hashAgentToken } = require('../auth.js');
  const token = generateAgentToken();
  db.createAgentToken({ clientId: 'agent-soc-1', tokenHash: hashAgentToken(token) });
  const co = db.createCompany({ name: 'SockCo' });
  db.upsertClient({ id: 'agent-soc-1', name: 'SOCK-PC', companyId: co.id });

  await new Promise((resolve, reject) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'agent', clientId: 'agent-soc-1' },
      auth: { token }, reconnection: false, timeout: 3000,
    });
    s.on('connect', () => {
      s.emit('threat_alert', { category: 'ransomware', kind: 'ransomware_canary', severity: 'CRITICAL', detail: 'canary tripped' });
      setTimeout(() => { s.disconnect(); resolve(); }, 300);
    });
    s.on('connect_error', (e) => reject(new Error('connect failed: ' + e.message)));
  });

  const incidents = db.listIncidents({ companyIds: [co.id], statuses: ['open'] });
  expect(incidents).toHaveLength(1);
  expect(incidents[0].severity).toBe('CRITICAL');
  expect(incidents[0].signalCounts.endpoint_alert).toBe(1);
});
