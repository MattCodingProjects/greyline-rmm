// server/test/soc-routes.e2e.test.js
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let app, db, adminCookie, opCookie, coA, coB, incA, incB;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-socroute-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-socroute'; process.env.AGENT_KEY = 'x'; process.env.NODE_ENV = 'test';
  process.env.LLM_API_KEY = '';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  coA = db.createCompany({ name: 'Acme' });
  coB = db.createCompany({ name: 'Beta' });
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('correct-horse-admin1'), role: 'admin' });
  db.createUser({ email: 'op@x.com', passwordHash: await hashPassword('correct-horse-oper11'), role: 'operator', companyIds: [coA.id] });
  incA = db.createIncident({ companyId: coA.id, severity: 'CRITICAL', title: 'A-crit', signalRef: { kind: 'endpoint_alert', refId: 1 }, correlationKeys: ['client:c1'], signalAt: 1000 });
  incB = db.createIncident({ companyId: coB.id, severity: 'WARNING', title: 'B-warn', signalRef: { kind: 'endpoint_alert', refId: 2 }, correlationKeys: ['client:c2'], signalAt: 2000 });
  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));
  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
  opCookie = (await request(app).post('/api/auth/login').send({ email: 'op@x.com', password: 'correct-horse-oper11' })).headers['set-cookie'][0];
});

describe('incident routes', () => {
  it('requires auth on every route (auth regression)', async () => {
    expect((await request(app).get('/api/security/incidents')).status).toBe(401);
    expect((await request(app).get('/api/security/incidents/' + incA.id)).status).toBe(401);
    expect((await request(app).patch('/api/security/incidents/' + incA.id + '/status').send({ status: 'resolved' })).status).toBe(401);
  });

  it('admin sees the fleet, sorted severity-first, with company names', async () => {
    const res = await request(app).get('/api/security/incidents').set('Cookie', adminCookie);
    expect(res.status).toBe(200);
    expect(res.body.map((i) => i.title)).toEqual(['A-crit', 'B-warn']);
    expect(res.body[0].companyName).toBe('Acme');
  });

  it('scoped operator sees only their companies; foreign company filter 404s', async () => {
    const res = await request(app).get('/api/security/incidents').set('Cookie', opCookie);
    expect(res.body.map((i) => i.title)).toEqual(['A-crit']);
    expect((await request(app).get('/api/security/incidents?companyId=' + coB.id).set('Cookie', opCookie)).status).toBe(404);
  });

  it('detail hydrates signals and 404s cross-tenant', async () => {
    const ok = await request(app).get('/api/security/incidents/' + incA.id).set('Cookie', adminCookie);
    expect(ok.status).toBe(200);
    expect(ok.body.companyName).toBe('Acme');
    expect(Array.isArray(ok.body.signals)).toBe(true);
    expect(ok.body.signals[0].kind).toBe('endpoint_alert');
    expect((await request(app).get('/api/security/incidents/' + incB.id).set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).get('/api/security/incidents/nope').set('Cookie', adminCookie)).status).toBe(404);
  });

  it('PATCH lifecycle: ack then resolve; invalid transitions 409; bad status 400; scoped 404', async () => {
    const ack = await request(app).patch('/api/security/incidents/' + incA.id + '/status').set('Cookie', opCookie).send({ status: 'acknowledged' });
    expect(ack.status).toBe(200);
    expect(ack.body.status).toBe('acknowledged');
    expect(ack.body.acknowledgedBy).toBe('op@x.com');
    const res = await request(app).patch('/api/security/incidents/' + incA.id + '/status').set('Cookie', opCookie).send({ status: 'resolved', note: 'contained' });
    expect(res.status).toBe(200);
    expect(res.body.resolutionNote).toBe('contained');
    expect((await request(app).patch('/api/security/incidents/' + incA.id + '/status').set('Cookie', opCookie).send({ status: 'acknowledged' })).status).toBe(409);
    expect((await request(app).patch('/api/security/incidents/' + incA.id + '/status').set('Cookie', adminCookie).send({ status: 'sideways' })).status).toBe(400);
    expect((await request(app).patch('/api/security/incidents/' + incB.id + '/status').set('Cookie', opCookie).send({ status: 'resolved' })).status).toBe(404);
  });

  it('PATCH records the correct from/to on the audit chain (audit-chain integrity regression)', async () => {
    const res = await request(app).patch('/api/security/incidents/' + incB.id + '/status').set('Cookie', adminCookie).send({ status: 'acknowledged' });
    expect(res.status).toBe(200);
    const chain = db.getAuditChain();
    const entry = [...chain].reverse().find((e) => e.type === 'incident_status_changed' && e.payload.incidentId === incB.id);
    expect(entry).toBeTruthy();
    expect(entry.payload.from).toBe('open');
    expect(entry.payload.to).toBe('acknowledged');
    expect(entry.payload.from).not.toBe(entry.payload.to);
  });
});
