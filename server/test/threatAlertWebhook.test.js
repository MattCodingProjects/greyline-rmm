import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

let serverMod, db, ioClient, port;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-threat-webhook-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-threat-webhook';
  process.env.AGENT_KEY = 'legacy-agent-key';
  process.env.FIXIT_WEBHOOK_URL = 'http://sidecar.test/alert';
  process.env.FIXIT_WEBHOOK_SECRET = 'webhook-test-secret';
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../index.js')];
  delete require.cache[require.resolve('../fixitWebhook.js')];
  serverMod = require('../index.js');
  db = require('../db.js');
  ioClient = require('socket.io-client');

  await new Promise((resolve) => serverMod.server.listen(0, '127.0.0.1', () => {
    port = serverMod.server.address().port;
    resolve();
  }));
});

afterAll(async () => {
  await new Promise((resolve) => serverMod.server.close(resolve));
});

describe('threat_alert webhook firing', () => {
  it('fires fixit webhook when an agent reports a threat_alert', async () => {
    const captured = [];
    global.fetch = vi.fn(async (url, init) => {
      captured.push({ url, body: JSON.parse(init.body), sig: init.headers['x-greyline-signature'] });
      return new Response('ok', { status: 200 });
    });
    const token = issueAgentToken(db, 'c-test-1');

    const sock = ioClient(`http://127.0.0.1:${port}`, {
      query: { type: 'agent', clientId: 'c-test-1', clientName: 'TestPC' },
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });

    await new Promise((resolve, reject) => {
      sock.on('connect', resolve);
      sock.on('connect_error', reject);
    });

    sock.emit('threat_alert', {
      type: 'high_cpu',
      severity: 'high',
      title: 'CPU spike',
      message: 'outlook.exe 92%',
    });

    // Give the server a moment to process + fire webhook
    await new Promise((r) => setTimeout(r, 250));
    sock.disconnect();

    expect(captured.length).toBe(1);
    expect(captured[0].url).toBe('http://sidecar.test/alert');
    expect(captured[0].body.clientId).toBe('c-test-1');
    expect(captured[0].body.severity).toBe('high');
    expect(captured[0].body.kind).toBe('high_cpu');
    expect(captured[0].sig).toMatch(/^sha256=[a-f0-9]{64}$/);
  });
});
