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

function appWith(user) {
  const app = express();
  app.use(express.json());
  const io = { to: () => ({ emit: () => {} }), emit: () => {} };
  app.use((req, _res, next) => { req.user = user; req.io = io; next(); });
  app.use('/api/actions', actionsRoute);
  return app;
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-halt-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-halt';
  process.env.NODE_ENV = 'test';
  delete process.env.GREYLINE_DISPATCH_HALT;

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../dispatchHalt.js')];
  delete require.cache[require.resolve('../routes/actions.js')];
  db = require('../db.js');
  actionsRoute = require('../routes/actions.js');

  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
});

describe('POST /api/actions halt enforcement', () => {
  it('503s a mutating action when the device is halted', async () => {
    db.setDispatchHalt('client', 'dev-1', true, { by: 'matt' });
    const res = await request(appWith({ role: 'admin', email: 'a@b.c' }))
      .post('/api/actions').send({ clientId: 'dev-1', type: 'restart_service', payload: { name: 'spooler' } });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: 'dispatch halted', scope: 'client' });
  });

  it('allows a read-only action through a db halt', async () => {
    db.setDispatchHalt('client', 'dev-1', true, { by: 'matt' });
    const res = await request(appWith({ role: 'admin', email: 'a@b.c' }))
      .post('/api/actions').send({ clientId: 'dev-1', type: 'disk_usage', payload: {} });
    expect(res.status).toBe(200);
  });

  it('records the dispatch on the audit chain with impact on the action record', async () => {
    await request(appWith({ role: 'admin', email: 'a@b.c' }))
      .post('/api/actions').send({ clientId: 'dev-1', type: 'iisreset', payload: {} });
    const chain = db.getAuditChain();
    expect(chain.some(e => e.type === 'action_dispatched' && e.payload.type === 'iisreset')).toBe(true);
    const action = db.getRecentActions({ clientId: 'dev-1' })[0];
    expect(action.impact).toMatchObject({ blastRadius: 'high', reversible: false });
  });
});
