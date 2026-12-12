import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
let actionsRoute;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function appWith(user) {
  const app = express();
  app.use(express.json());
  const io = { to: () => ({ emit: () => {} }), emit: () => {} };
  app.use((req, _res, next) => { req.user = user; req.io = io; next(); });
  app.use('/api/actions', actionsRoute);
  return app;
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-timeout-audit-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-timeout-audit';
  process.env.NODE_ENV = 'test';
  process.env.ACTION_TIMEOUT_MS = '50'; // must be set before requiring the route
  delete process.env.GREYLINE_DISPATCH_HALT;

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../dispatchHalt.js')];
  delete require.cache[require.resolve('../routes/actions.js')];
  db = require('../db.js');
  actionsRoute = require('../routes/actions.js');

  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
});

describe('action timeout audit trail', () => {
  it('appends an action_result/timeout audit event on the async timeout path', async () => {
    const res = await request(appWith({ role: 'admin', email: 'a@b.c' }))
      .post('/api/actions').send({ clientId: 'dev-1', type: 'iisreset', payload: {} });
    expect(res.body.status).toBe('sent');

    await sleep(120); // exceed the 50ms timeout
    const chain = db.getAuditChain();
    expect(chain.some((e) => e.type === 'action_result' && e.payload.status === 'timeout')).toBe(true);
    expect(db.verifyAuditChain().ok).toBe(true);
  });

  it('appends an action_result/timeout audit event on the sync (wait) timeout path', async () => {
    const res = await request(appWith({ role: 'admin', email: 'a@b.c' }))
      .post('/api/actions').send({ clientId: 'dev-1', type: 'iisreset', payload: {}, wait: true });
    expect(res.body.status).toBe('timeout');

    const chain = db.getAuditChain();
    expect(chain.some((e) => e.type === 'action_result' && e.payload.status === 'timeout')).toBe(true);
    expect(db.verifyAuditChain().ok).toBe(true);
  });
});
