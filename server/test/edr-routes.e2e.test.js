import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let app, db, adminCookie, opCookie, coA, coB, fixture;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-edrroute-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-edrroute'; process.env.AGENT_KEY = 'x'; process.env.NODE_ENV = 'test';
  process.env.LLM_API_KEY = '';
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
  fixture = require('../security/edr/__fixtures__/defender-sample.json');
  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
  opCookie = (await request(app).post('/api/auth/login').send({ email: 'op@x.com', password: 'correct-horse-oper11' })).headers['set-cookie'][0];
});

describe('EDR routes', () => {
  it('requires auth', async () => {
    expect((await request(app).get('/api/security/edr/alerts?companyId=' + coA.id)).status).toBe(401);
  });
  it('ingests for an allowed company (201) and 422s malformed / unknown-provider payloads', async () => {
    const ok = await request(app).post('/api/security/edr/ingest').set('Cookie', adminCookie).send({ companyId: coA.id, payload: fixture });
    expect(ok.status).toBe(201);
    expect(ok.body.total).toBe(5);
    expect(ok.body.resolvedOnUpload).toBe(1);
    const bad = await request(app).post('/api/security/edr/ingest').set('Cookie', adminCookie).send({ companyId: coA.id, payload: { provider: 'defender' } });
    expect(bad.status).toBe(422);
    const unknown = await request(app).post('/api/security/edr/ingest').set('Cookie', adminCookie).send({ companyId: coA.id, payload: { provider: 'sentinelone', alerts: [] } });
    expect(unknown.status).toBe(422);
  });
  it('accepts a large multi-alert payload (body cap raised past the 10kb default)', async () => {
    const big = { provider: 'defender', alerts: Array.from({ length: 200 }, (_, i) => ({
      id: 'bulk-' + i, title: 'T'.repeat(200), category: 'suspiciousActivity', severity: 'low', status: 'new', createdDateTime: '2026-07-20T09:00:00Z',
    })) };
    const res = await request(app).post('/api/security/edr/ingest').set('Cookie', adminCookie).send({ companyId: coA.id, payload: big });
    expect(res.status).toBe(201);
    expect(res.body.total).toBe(200);
  });
  it('rejects ingest for a non-existent company (404)', async () => {
    expect((await request(app).post('/api/security/edr/ingest').set('Cookie', adminCookie).send({ companyId: 'nope', payload: fixture })).status).toBe(404);
  });
  it('scopes alerts by company (operator cannot see company B) and strips internal fields', async () => {
    await request(app).post('/api/security/edr/ingest').set('Cookie', adminCookie).send({ companyId: coB.id, payload: fixture });
    expect((await request(app).get('/api/security/edr/alerts?companyId=' + coB.id).set('Cookie', opCookie)).status).toBe(404);
    const ok = await request(app).get('/api/security/edr/alerts?companyId=' + coA.id).set('Cookie', adminCookie);
    expect(ok.status).toBe(200);
    expect(Array.isArray(ok.body)).toBe(true);
    expect(ok.body[0].companyId).toBeUndefined();
    expect(ok.body[0].triageModel).toBeUndefined();
  });
  it('marks an alert reviewed, scoped; 404 for unknown id', async () => {
    const list = await request(app).get('/api/security/edr/alerts?companyId=' + coA.id).set('Cookie', adminCookie);
    const id = list.body[0].id;
    const res = await request(app).patch('/api/security/edr/alerts/' + id + '/reviewed').set('Cookie', adminCookie).send({});
    expect(res.status).toBe(200);
    expect(res.body.reviewed).toBe(true);
    expect((await request(app).patch('/api/security/edr/alerts/nope/reviewed').set('Cookie', adminCookie).send({})).status).toBe(404);
  });
});
