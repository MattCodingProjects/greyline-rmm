import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Regression for pentest finding B2: PATCH /api/clients/:id {operatorEnforce} was
// reachable by any company-scoped operator (role:'any'), so a non-admin (or a stolen
// non-admin session) could DISABLE the fail-closed signed-action gate an admin set,
// then dispatch unsigned actions. operatorEnforce must be admin-only, like
// dispatch-halt and decommission.
let app, db, adminCookie, scopedCookie, coA;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-opEnforceAdmin-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-openforceadmin';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../auth.js', '../index.js']) delete require.cache[require.resolve(m)];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  coA = db.createCompany({ name: 'Acme' });
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('correct-horse-admin1'), role: 'admin' });
  db.createUser({ email: 'op@x.com', passwordHash: await hashPassword('correct-horse-oper11'), role: 'operator', companyIds: [coA.id] });
  ({ app } = require('../index.js'));
  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
  scopedCookie = (await request(app).post('/api/auth/login').send({ email: 'op@x.com', password: 'correct-horse-oper11' })).headers['set-cookie'][0];
});

beforeEach(() => {
  db.upsertClient({ id: 'cl-a1', name: 'acme-1', companyId: coA.id, status: 'online', operatorEnforce: true });
});

describe('operatorEnforce is admin-only', () => {
  it('forbids a non-admin operator from disabling operatorEnforce on their own device', async () => {
    const res = await request(app).patch('/api/clients/cl-a1').set('Cookie', scopedCookie).send({ operatorEnforce: false });
    expect(res.status).toBe(403);
    expect(db.getClient('cl-a1').operatorEnforce).toBe(true); // unchanged
  });

  it('still lets a non-admin operator PATCH a benign field on their device', async () => {
    const res = await request(app).patch('/api/clients/cl-a1').set('Cookie', scopedCookie).send({ name: 'renamed' });
    expect(res.status).toBe(200);
  });

  it('allows an admin to toggle operatorEnforce', async () => {
    const res = await request(app).patch('/api/clients/cl-a1').set('Cookie', adminCookie).send({ operatorEnforce: false });
    expect(res.status).toBe(200);
    expect(db.getClient('cl-a1').operatorEnforce).toBe(false);
  });
});
