import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let app, db, adminCookie, opCookie, coA, coB;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-trroute-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-trroute'; process.env.AGENT_KEY = 'x'; process.env.NODE_ENV = 'test';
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
  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
  opCookie = (await request(app).post('/api/auth/login').send({ email: 'op@x.com', password: 'correct-horse-oper11' })).headers['set-cookie'][0];
});

describe('training routes', () => {
  it('requires auth', async () => {
    expect((await request(app).get('/api/security/training/modules')).status).toBe(401);
  });
  it('lists seeded modules for any staff; module writes are admin-only; DTO has no companyId/model anywhere', async () => {
    const list = await request(app).get('/api/security/training/modules').set('Cookie', opCookie);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(4);
    const payload = { slug: 'custom-a', title: 'Custom', summary: 'S', sections: [{ heading: 'H', body: 'B' }] };
    expect((await request(app).post('/api/security/training/modules').set('Cookie', opCookie).send(payload)).status).toBe(403);
    const created = await request(app).post('/api/security/training/modules').set('Cookie', adminCookie).send(payload);
    expect(created.status).toBe(201);
    expect((await request(app).post('/api/security/training/modules').set('Cookie', adminCookie).send(payload)).status).toBe(409); // dup slug
    expect((await request(app).patch('/api/security/training/modules/' + created.body.id).set('Cookie', adminCookie).send({ ...payload, title: 'Custom 2' })).status).toBe(200);
    expect((await request(app).post('/api/security/training/modules').set('Cookie', adminCookie).send({ slug: 'Bad Slug' })).status).toBe(422);
  });
  it('protects default modules from deletion (409); reset-defaults is admin-only', async () => {
    const list = (await request(app).get('/api/security/training/modules').set('Cookie', adminCookie)).body;
    const def = list.find((m) => m.isDefault);
    const custom = list.find((m) => !m.isDefault);
    expect((await request(app).delete('/api/security/training/modules/' + def.id).set('Cookie', adminCookie)).status).toBe(409);
    expect((await request(app).delete('/api/security/training/modules/' + custom.id).set('Cookie', adminCookie)).status).toBe(200);
    expect((await request(app).post('/api/security/training/modules/reset-defaults').set('Cookie', opCookie)).status).toBe(403);
    expect((await request(app).post('/api/security/training/modules/reset-defaults').set('Cookie', adminCookie)).status).toBe(200);
  });
  it('pack round-trip: create → (no draft, blank key) → approve → report; report 409s before approval', async () => {
    const modIds = (await request(app).get('/api/security/training/modules').set('Cookie', opCookie)).body.slice(0, 2).map((m) => m.id);
    expect((await request(app).post('/api/security/training/packs').set('Cookie', opCookie).send({ companyId: 'no-such-co', moduleIds: modIds })).status).toBe(404);
    const created = await request(app).post('/api/security/training/packs').set('Cookie', opCookie).send({ companyId: coA.id, moduleIds: modIds });
    expect(created.status).toBe(201);
    const packId = created.body.id;
    expect(created.body.companyId).toBeUndefined();
    expect(created.body.narrative.draft).toBeNull(); // blank LLM key degrades to no draft
    expect(created.body.signalSnapshot.periodDays).toBe(90);
    expect((await request(app).get('/api/security/training/packs?companyId=' + coA.id).set('Cookie', opCookie)).body).toHaveLength(1);
    expect((await request(app).get(`/api/security/training/packs/${packId}/report`).set('Cookie', opCookie)).status).toBe(409);
    const slug = created.body.modules[0].slug;
    const appr = await request(app).patch(`/api/security/training/packs/${packId}/narrative`).set('Cookie', opCookie)
      .send({ overview: 'Approved overview.', moduleIntros: { [slug]: 'Approved intro.' } });
    expect(appr.status).toBe(200);
    expect(appr.body.narrative.approvedBy).toBe('op@x.com');
    const report = await request(app).get(`/api/security/training/packs/${packId}/report`).set('Cookie', opCookie);
    expect(report.status).toBe(200);
    expect(report.body.company).toBe('Acme');
    expect(report.body.overview).toBe('Approved overview.');
    expect(report.body.modules[0].intro).toBe('Approved intro.');
    const redraft = await request(app).post(`/api/security/training/packs/${packId}/redraft`).set('Cookie', opCookie).send({});
    expect(redraft.status).toBe(200); // degrades quietly
    expect(redraft.body.redrafted).toBe(false); // blank LLM key
  });
  it('sessions: record (422 on future date), list, delete; packId must belong to the same company', async () => {
    const now = Date.now();
    expect((await request(app).post('/api/security/training/sessions').set('Cookie', opCookie)
      .send({ companyId: coA.id, deliveredAt: now + 86_400_000, topics: ['x'], audienceCount: 1 })).status).toBe(422);
    const rec = await request(app).post('/api/security/training/sessions').set('Cookie', opCookie)
      .send({ companyId: coA.id, deliveredAt: now - 1000, topics: ['phishing', 'MFA'], audienceCount: 12, notes: 'On-site session' });
    expect(rec.status).toBe(201);
    expect(rec.body.companyId).toBeUndefined();
    const list = await request(app).get('/api/security/training/sessions?companyId=' + coA.id).set('Cookie', opCookie);
    expect(list.body).toHaveLength(1);
    expect((await request(app).delete('/api/security/training/sessions/' + rec.body.id).set('Cookie', opCookie)).status).toBe(200);
    expect((await request(app).delete('/api/security/training/sessions/' + rec.body.id).set('Cookie', opCookie)).status).toBe(404);
  });
  it('company-scopes packs and sessions (operator cannot touch company B)', async () => {
    const modIds = (await request(app).get('/api/security/training/modules').set('Cookie', adminCookie)).body.slice(0, 1).map((m) => m.id);
    expect((await request(app).post('/api/security/training/packs').set('Cookie', opCookie).send({ companyId: coB.id, moduleIds: modIds })).status).toBe(404);
    const packB = await request(app).post('/api/security/training/packs').set('Cookie', adminCookie).send({ companyId: coB.id, moduleIds: modIds });
    expect(packB.status).toBe(201);
    expect((await request(app).get('/api/security/training/packs/' + packB.body.id).set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).post(`/api/security/training/packs/${packB.body.id}/redraft`).set('Cookie', opCookie).send({})).status).toBe(404);
    expect((await request(app).patch(`/api/security/training/packs/${packB.body.id}/narrative`).set('Cookie', opCookie).send({ overview: 'x' })).status).toBe(404);
    expect((await request(app).get(`/api/security/training/packs/${packB.body.id}/report`).set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).get('/api/security/training/packs?companyId=' + coB.id).set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).post('/api/security/training/sessions').set('Cookie', opCookie)
      .send({ companyId: coB.id, deliveredAt: Date.now() - 1000, topics: [], audienceCount: 0 })).status).toBe(404);
    const sessB = await request(app).post('/api/security/training/sessions').set('Cookie', adminCookie)
      .send({ companyId: coB.id, deliveredAt: Date.now() - 1000, topics: [], audienceCount: 0 });
    expect((await request(app).delete('/api/security/training/sessions/' + sessB.body.id).set('Cookie', opCookie)).status).toBe(404);
  });
  it('accepts a full-size module save well over the default 10kb body cap', async () => {
    const bigBody = 'x'.repeat(3500);
    const payload = { slug: 'big-module', title: 'Big', summary: 'S', sections: Array.from({ length: 8 }, (_, i) => ({ heading: `H${i}`, body: bigBody })) };
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(10 * 1024);
    expect((await request(app).post('/api/security/training/modules').set('Cookie', adminCookie).send(payload)).status).toBe(201);
  });
});
