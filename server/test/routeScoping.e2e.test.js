import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// A scoped (non-admin) operator must only see/act on devices in their companies.
// Admins remain unrestricted. Covers clients, metrics, and alerts routes.
let app;
let db;
let adminCookie;
let scopedCookie;
let coA;
let coB;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-scoping-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-scoping';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');

  coA = db.createCompany({ name: 'Acme' });
  coB = db.createCompany({ name: 'Beta' });
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('correct-horse-admin1'), role: 'admin' });
  db.createUser({ email: 'op@x.com', passwordHash: await hashPassword('correct-horse-oper11'), role: 'operator', companyIds: [coA.id] });

  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));

  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
  scopedCookie = (await request(app).post('/api/auth/login').send({ email: 'op@x.com', password: 'correct-horse-oper11' })).headers['set-cookie'][0];
});

beforeEach(() => {
  // Keep companies + users, reset device/alert state and re-seed.
  db.upsertClient({ id: 'cl-a1', name: 'acme-1', companyId: coA.id, status: 'online' });
  db.upsertClient({ id: 'cl-b1', name: 'beta-1', companyId: coB.id, status: 'online' });
  db.insertMetric('cl-a1', { cpu: 10, timestamp: 1000 });
  db.insertMetric('cl-b1', { cpu: 20, timestamp: 2000 });
});

describe('route company-scoping', () => {
  it('admin sees all clients; scoped operator sees only their company', async () => {
    const all = await request(app).get('/api/clients').set('Cookie', adminCookie);
    expect(all.body.map(c => c.id).sort()).toEqual(expect.arrayContaining(['cl-a1', 'cl-b1']));

    const scoped = await request(app).get('/api/clients').set('Cookie', scopedCookie);
    const ids = scoped.body.map(c => c.id);
    expect(ids).toContain('cl-a1');
    expect(ids).not.toContain('cl-b1');
  });

  it('scoped operator gets 404 on an out-of-scope device', async () => {
    expect((await request(app).get('/api/clients/cl-a1').set('Cookie', scopedCookie)).status).toBe(200);
    expect((await request(app).get('/api/clients/cl-b1').set('Cookie', scopedCookie)).status).toBe(404);
  });

  it('scoped operator cannot PATCH or DELETE an out-of-scope device', async () => {
    expect((await request(app).patch('/api/clients/cl-b1').set('Cookie', scopedCookie).send({ name: 'x' })).status).toBe(404);
    expect((await request(app).delete('/api/clients/cl-b1').set('Cookie', scopedCookie)).status).toBe(404);
    // still present for admin
    expect((await request(app).get('/api/clients/cl-b1').set('Cookie', adminCookie)).status).toBe(200);
  });

  it('scoped operator cannot read out-of-scope metrics', async () => {
    expect((await request(app).get('/api/metrics/cl-a1/latest').set('Cookie', scopedCookie)).status).toBe(200);
    expect((await request(app).get('/api/metrics/cl-b1/latest').set('Cookie', scopedCookie)).status).toBe(404);
    expect((await request(app).get('/api/metrics/cl-b1/history').set('Cookie', scopedCookie)).status).toBe(404);
  });

  it('alerts list and per-alert mutations are scoped', async () => {
    const aA = db.insertAlert({ client_id: 'cl-a1', type: 'cpu', severity: 'WARNING', timestamp: 1000 });
    const aB = db.insertAlert({ client_id: 'cl-b1', type: 'cpu', severity: 'WARNING', timestamp: 2000 });

    const list = await request(app).get('/api/alerts').set('Cookie', scopedCookie);
    const alertClientIds = list.body.map(a => a.client_id);
    expect(alertClientIds).toContain('cl-a1');
    expect(alertClientIds).not.toContain('cl-b1');

    // cannot resolve/delete an out-of-scope alert
    expect((await request(app).patch(`/api/alerts/${aB.id}/resolve`).set('Cookie', scopedCookie)).status).toBe(404);
    expect((await request(app).delete(`/api/alerts/${aB.id}`).set('Cookie', scopedCookie)).status).toBe(404);
    // can resolve own
    expect((await request(app).patch(`/api/alerts/${aA.id}/resolve`).set('Cookie', scopedCookie)).status).toBe(200);
  });
});

describe('companies route authorization', () => {
  it('GET /api/companies is scoped — operator sees only their company', async () => {
    const admin = await request(app).get('/api/companies').set('Cookie', adminCookie);
    expect(admin.body.map(c => c.id).sort()).toEqual(expect.arrayContaining([coA.id, coB.id]));

    const scoped = await request(app).get('/api/companies').set('Cookie', scopedCookie);
    const ids = scoped.body.map(c => c.id);
    expect(ids).toContain(coA.id);
    expect(ids).not.toContain(coB.id);
  });

  it('GET /api/companies/:id returns 404 for an out-of-scope company', async () => {
    expect((await request(app).get(`/api/companies/${coA.id}`).set('Cookie', scopedCookie)).status).toBe(200);
    expect((await request(app).get(`/api/companies/${coB.id}`).set('Cookie', scopedCookie)).status).toBe(404);
    // admin still sees it
    expect((await request(app).get(`/api/companies/${coB.id}`).set('Cookie', adminCookie)).status).toBe(200);
  });

  it('POST/PATCH/DELETE /api/companies require admin', async () => {
    expect((await request(app).post('/api/companies').set('Cookie', scopedCookie).send({ name: 'Nope' })).status).toBe(403);
    expect((await request(app).patch(`/api/companies/${coA.id}`).set('Cookie', scopedCookie).send({ name: 'Renamed' })).status).toBe(403);
    const del = await request(app).delete(`/api/companies/${coB.id}`).set('Cookie', scopedCookie);
    expect(del.status).toBe(403);
    // Beta must still exist after the rejected delete.
    expect(db.getCompany(coB.id)).toBeTruthy();
  });

  it('admin can still create + delete companies', async () => {
    const created = await request(app).post('/api/companies').set('Cookie', adminCookie).send({ name: 'Gamma' });
    expect(created.status).toBe(201);
    expect((await request(app).delete(`/api/companies/${created.body.id}`).set('Cookie', adminCookie)).status).toBe(200);
  });
});

describe('bot route authorization', () => {
  it('scoped operator is forbidden from the bot admin proxy (cross-tenant PII)', async () => {
    expect((await request(app).get('/api/bot/conversations').set('Cookie', scopedCookie)).status).toBe(403);
    expect((await request(app).get('/api/bot/health').set('Cookie', scopedCookie)).status).toBe(403);
  });
});

describe('actions batch-delete scoping', () => {
  beforeEach(() => {
    db.deleteActions(['del-a', 'del-b']); // avoid cross-test duplicate rows
    db.insertAction({ id: 'del-a', clientId: 'cl-a1', type: 'disk_usage', dispatchedAt: 1000, status: 'success' });
    db.insertAction({ id: 'del-b', clientId: 'cl-b1', type: 'disk_usage', dispatchedAt: 2000, status: 'success' });
  });

  it('scoped operator cannot delete another company\'s action rows', async () => {
    const res = await request(app).post('/api/actions/batch-delete').set('Cookie', scopedCookie).send({ ids: ['del-a', 'del-b'] });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(1); // only del-a (their own) was removed
    expect(db.getActionById('del-b')).toBeTruthy(); // out-of-scope row survives
    expect(db.getActionById('del-a')).toBeFalsy();
  });

  it('admin can delete any company\'s action rows', async () => {
    const res = await request(app).post('/api/actions/batch-delete').set('Cookie', adminCookie).send({ ids: ['del-b'] });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(1);
    expect(db.getActionById('del-b')).toBeFalsy();
  });
});

describe('PATCH /api/clients/:id company reassignment scoping', () => {
  it('scoped operator cannot move their device into a company they do not own', async () => {
    const res = await request(app).patch('/api/clients/cl-a1').set('Cookie', scopedCookie).send({ companyId: coB.id });
    expect(res.status).toBe(403);
    expect(db.getClient('cl-a1').companyId).toBe(coA.id); // unchanged
  });

  it('admin can reassign a device to another company', async () => {
    const res = await request(app).patch('/api/clients/cl-a1').set('Cookie', adminCookie).send({ companyId: coB.id });
    expect(res.status).toBe(200);
    expect(db.getClient('cl-a1').companyId).toBe(coB.id);
    // restore for other tests
    db.updateClient('cl-a1', { companyId: coA.id });
  });
});
