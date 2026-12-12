import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let serverMod;
let ioClient;
let port;
let db;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-sock-auth-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-sock-auth';
  process.env.AGENT_KEY = 'legacy-key-for-back-compat';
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

function connectAgent(opts) {
  return new Promise((resolve) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'agent', clientId: opts.clientId, ...(opts.secret ? { secret: opts.secret } : {}) },
      auth: opts.token ? { token: opts.token } : {},
      reconnection: false,
      timeout: 1500,
    });
    s.on('connect', () => { s.disconnect(); resolve({ ok: true }); });
    s.on('connect_error', (e) => resolve({ ok: false, err: e.message }));
  });
}

describe('agent socket auth', () => {
  it('accepts a valid per-agent token', async () => {
    const { generateAgentToken, hashAgentToken } = require('../auth.js');
    const token = generateAgentToken();
    db.createAgentToken({ clientId: 'agent-01', tokenHash: hashAgentToken(token) });
    const r = await connectAgent({ clientId: 'agent-01', token });
    expect(r.ok).toBe(true);
  });

  it('rejects a revoked token', async () => {
    const { generateAgentToken, hashAgentToken } = require('../auth.js');
    const token = generateAgentToken();
    const rec = db.createAgentToken({ clientId: 'agent-02', tokenHash: hashAgentToken(token) });
    db.revokeAgentToken(rec.id);
    const r = await connectAgent({ clientId: 'agent-02', token });
    expect(r.ok).toBe(false);
  });

  it('rejects token use for a different clientId', async () => {
    const { generateAgentToken, hashAgentToken } = require('../auth.js');
    const token = generateAgentToken();
    db.createAgentToken({ clientId: 'agent-owned', tokenHash: hashAgentToken(token) });
    const r = await connectAgent({ clientId: 'agent-other', token });
    expect(r.ok).toBe(false);
  });

  it('rejects legacy AGENT_KEY for live agent sockets', async () => {
    const r = await connectAgent({ clientId: 'agent-legacy', secret: 'legacy-key-for-back-compat' });
    expect(r.ok).toBe(false);
  });
});
