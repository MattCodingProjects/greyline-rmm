import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
let safety;

function appWith(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/api', safety);
  return app;
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-safety-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-safety';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../routes/safety.js')];
  db = require('../db.js');
  safety = require('../routes/safety.js');
});

describe('safety routes', () => {
  it('GET /api/dispatch-halt returns current state (admin)', async () => {
    const res = await request(appWith({ role: 'admin' })).get('/api/dispatch-halt');
    expect(res.status).toBe(200);
    expect(res.body.fleet.halted).toBe(false);
  });

  it('PATCH flips a fleet halt and writes an audit event', async () => {
    const res = await request(appWith({ role: 'admin', email: 'a@b.c' }))
      .patch('/api/dispatch-halt').send({ scope: 'fleet', halted: true, reason: 'test' });
    expect(res.status).toBe(200);
    expect(res.body.state.fleet.halted).toBe(true);
    expect(db.getAuditChain().some(e => e.type === 'kill_switch_toggled')).toBe(true);
  });

  it('rejects a non-admin', async () => {
    // requireScope's access:'session' check rejects an orchestrator-role
    // principal with 401 (session-only endpoint) before the admin-role check
    // ever runs — same semantics already covered in routePolicy.test.js
    // ("session rejects the orchestrator bearer with 401") and
    // botProxy.e2e.test.js. The old inline requireAdmin() returned 403 here
    // because it only ever checked role; the reject decision is unchanged.
    const res = await request(appWith({ role: 'orchestrator', companyId: 'co-1' }))
      .patch('/api/dispatch-halt').send({ scope: 'fleet', halted: true });
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session user with 403', async () => {
    // A reachable session principal (e.g. an operator) passes requireScope's
    // access:'session' check, then is rejected by the role:'admin' check —
    // this is the 403 branch the orchestrator-401 test above does not cover.
    const res = await request(appWith({ id: 'op1', role: 'operator', companyIds: [] }))
      .get('/api/dispatch-halt');
    expect(res.status).toBe(403);
  });

  it('GET /api/audit/verify returns ok for a clean chain', async () => {
    db.appendAuditEvent('x', 'm', {});
    const res = await request(appWith({ role: 'admin' })).get('/api/audit/verify');
    expect(res.body.internal).toMatchObject({ ok: true });
    expect(res.body.anchored).toMatchObject({ ok: true });
  });
});
