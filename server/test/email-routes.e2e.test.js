import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let app, db, adminCookie, opCookie, coA, coB, demo;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-emailroute-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-emailroute'; process.env.AGENT_KEY = 'x'; process.env.NODE_ENV = 'test';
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
  demo = require('../security/email/__fixtures__/m365-sample.json');
  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
  opCookie = (await request(app).post('/api/auth/login').send({ email: 'op@x.com', password: 'correct-horse-oper11' })).headers['set-cookie'][0];
});

describe('email security routes', () => {
  it('requires auth', async () => {
    expect((await request(app).get('/api/security/email/events?companyId=' + coA.id)).status).toBe(401);
  });
  it('ingests for an allowed company (201) and 422s a malformed payload', async () => {
    const ok = await request(app).post('/api/security/email/ingest').set('Cookie', adminCookie).send({ companyId: coA.id, payload: demo });
    expect(ok.status).toBe(201);
    expect(ok.body.total).toBe(4);
    const bad = await request(app).post('/api/security/email/ingest').set('Cookie', adminCookie).send({ companyId: coA.id, payload: { provider: 'm365' } });
    expect(bad.status).toBe(422);
  });
  it('422s an unknown provider rather than 500ing (EDR parity)', async () => {
    const res = await request(app).post('/api/security/email/ingest').set('Cookie', adminCookie).send({ companyId: coA.id, payload: { provider: 'proofpoint', events: [] } });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('invalid_payload');
    expect(res.body.detail).toMatch(/proofpoint/);
  });
  it('rejects ingest for a non-existent company (404)', async () => {
    const res = await request(app).post('/api/security/email/ingest').set('Cookie', adminCookie).send({ companyId: 'nope', payload: demo });
    expect(res.status).toBe(404);
  });
  it('scopes events + digest by company (operator cannot see company B)', async () => {
    await request(app).post('/api/security/email/ingest').set('Cookie', adminCookie).send({ companyId: coB.id, payload: demo });
    expect((await request(app).get('/api/security/email/events?companyId=' + coB.id).set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).get('/api/security/email/digest?companyId=' + coB.id + '&days=30').set('Cookie', opCookie)).status).toBe(404);
    const ok = await request(app).get('/api/security/email/events?companyId=' + coA.id).set('Cookie', adminCookie);
    expect(ok.status).toBe(200);
    expect(Array.isArray(ok.body)).toBe(true);
  });
  it('marks an event reviewed, scoped', async () => {
    const list = await request(app).get('/api/security/email/events?companyId=' + coA.id).set('Cookie', adminCookie);
    const id = list.body[0].id;
    const res = await request(app).patch('/api/security/email/events/' + id + '/reviewed').set('Cookie', adminCookie).send({});
    expect(res.status).toBe(200);
    expect(res.body.reviewed).toBe(true);
    expect((await request(app).patch('/api/security/email/events/nope/reviewed').set('Cookie', adminCookie).send({})).status).toBe(404);
  });
  it('GET /events strips internal fields', async () => {
    const ok = await request(app).get('/api/security/email/events?companyId=' + coA.id).set('Cookie', adminCookie);
    expect(ok.status).toBe(200);
    expect(ok.body.length).toBeGreaterThan(0);
    for (const e of ok.body) {
      expect(e.companyId).toBeUndefined();
      expect(e.triageModel).toBeUndefined();
      expect(e.createdAt).toBeUndefined();
    }
    expect(ok.body[0].externalId).toBeTruthy(); // the client-visible payload survives the strip
  });
  it('PATCH /events/:id/reviewed strips internal fields', async () => {
    const list = await request(app).get('/api/security/email/events?companyId=' + coA.id).set('Cookie', adminCookie);
    const res = await request(app).patch('/api/security/email/events/' + list.body[0].id + '/reviewed').set('Cookie', adminCookie).send({});
    expect(res.status).toBe(200);
    expect(res.body.companyId).toBeUndefined();
    expect(res.body.triageModel).toBeUndefined();
    expect(res.body.createdAt).toBeUndefined();
    expect(res.body.reviewed).toBe(true);
  });
});
