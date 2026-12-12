import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let app, db, adminCookie, opCookie, coA, coB, incA, incB, snapshotTemplate;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-irroute-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-irroute'; process.env.AGENT_KEY = 'x'; process.env.NODE_ENV = 'test';
  process.env.LLM_API_KEY = '';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  ({ snapshotTemplate } = require('../security/ir/runbook.js'));
  const { hashPassword } = require('../auth.js');
  coA = db.createCompany({ name: 'Acme' });
  coB = db.createCompany({ name: 'Beta' });
  incA = db.createIncident({ companyId: coA.id, severity: 'CRITICAL', title: 'Inc A', signalRef: { kind: 'edr_alert', refId: 'r1' }, correlationKeys: [], signalAt: Date.now() });
  incB = db.createIncident({ companyId: coB.id, severity: 'CRITICAL', title: 'Inc B', signalRef: { kind: 'edr_alert', refId: 'r2' }, correlationKeys: [], signalAt: Date.now() });
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('correct-horse-admin1'), role: 'admin' });
  db.createUser({ email: 'op@x.com', passwordHash: await hashPassword('correct-horse-oper11'), role: 'operator', companyIds: [coA.id] });
  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));
  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
  opCookie = (await request(app).post('/api/auth/login').send({ email: 'op@x.com', password: 'correct-horse-oper11' })).headers['set-cookie'][0];
});

describe('IR routes', () => {
  it('requires auth', async () => {
    expect((await request(app).get('/api/security/ir/templates')).status).toBe(401);
  });
  it('lists seeded templates for any staff; template writes are admin-only', async () => {
    const list = await request(app).get('/api/security/ir/templates').set('Cookie', opCookie);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(3);
    const payload = { name: 'Custom', incidentKindHint: 'generic', phases: [{ title: 'P', targetOffsetMinutes: 5, steps: [{ title: 'S', description: '' }] }] };
    expect((await request(app).post('/api/security/ir/templates').set('Cookie', opCookie).send(payload)).status).toBe(403);
    const created = await request(app).post('/api/security/ir/templates').set('Cookie', adminCookie).send(payload);
    expect(created.status).toBe(201);
    expect((await request(app).patch('/api/security/ir/templates/' + created.body.id).set('Cookie', adminCookie).send({ ...payload, name: 'Custom 2' })).status).toBe(200);
    expect((await request(app).post('/api/security/ir/templates').set('Cookie', adminCookie).send({ name: '' })).status).toBe(422);
  });
  it('protects default templates from deletion (409); deletes custom', async () => {
    const list = (await request(app).get('/api/security/ir/templates').set('Cookie', adminCookie)).body;
    const def = list.find((t) => t.isDefault);
    const custom = list.find((t) => !t.isDefault);
    expect((await request(app).delete('/api/security/ir/templates/' + def.id).set('Cookie', adminCookie)).status).toBe(409);
    expect((await request(app).delete('/api/security/ir/templates/' + custom.id).set('Cookie', adminCookie)).status).toBe(200);
    expect((await request(app).post('/api/security/ir/templates/reset-defaults').set('Cookie', opCookie)).status).toBe(403);
    expect((await request(app).post('/api/security/ir/templates/reset-defaults').set('Cookie', adminCookie)).status).toBe(200);
  });
  it('runs the full runbook round-trip: activate → steps → complete → narrative → report', async () => {
    const tplId = (await request(app).get('/api/security/ir/templates').set('Cookie', opCookie)).body[0].id;
    const act = await request(app).post('/api/security/ir/runbooks').set('Cookie', opCookie).send({ incidentId: incA.id, templateId: tplId });
    expect(act.status).toBe(201);
    const rbId = act.body.id;
    expect((await request(app).post('/api/security/ir/runbooks').set('Cookie', opCookie).send({ incidentId: incA.id, templateId: tplId })).status).toBe(409);
    expect((await request(app).get('/api/security/ir/runbooks?incidentId=' + incA.id).set('Cookie', opCookie)).body.id).toBe(rbId);
    // premature complete → 409; skip-without-note → 422
    expect((await request(app).post(`/api/security/ir/runbooks/${rbId}/complete`).set('Cookie', opCookie).send({})).status).toBe(409);
    expect((await request(app).patch(`/api/security/ir/runbooks/${rbId}/steps/0/0`).set('Cookie', opCookie).send({ status: 'skipped' })).status).toBe(422);
    // report before completion → 409
    expect((await request(app).get(`/api/security/ir/runbooks/${rbId}/report`).set('Cookie', opCookie)).status).toBe(409);
    // close every step
    const rb = (await request(app).get('/api/security/ir/runbooks?incidentId=' + incA.id).set('Cookie', opCookie)).body;
    for (let p = 0; p < rb.phases.length; p++) {
      for (let s = 0; s < rb.phases[p].steps.length; s++) {
        const r = await request(app).patch(`/api/security/ir/runbooks/${rbId}/steps/${p}/${s}`).set('Cookie', opCookie).send({ status: 'done' });
        expect(r.status).toBe(200);
      }
    }
    expect((await request(app).post(`/api/security/ir/runbooks/${rbId}/complete`).set('Cookie', opCookie).send({})).status).toBe(200);
    // blank LLM key → no draft, and that's fine; approve a narrative + meta
    expect((await request(app).patch(`/api/security/ir/runbooks/${rbId}/narrative`).set('Cookie', opCookie).send({ approved: 'Approved story.' })).status).toBe(200);
    expect((await request(app).patch(`/api/security/ir/runbooks/${rbId}/meta`).set('Cookie', opCookie).send({ popiaFlag: true, recommendations: 'Enable MFA everywhere.' })).status).toBe(200);
    const report = await request(app).get(`/api/security/ir/runbooks/${rbId}/report`).set('Cookie', opCookie);
    expect(report.status).toBe(200);
    expect(report.body.narrative).toBe('Approved story.');
    expect(report.body.popia.guidance).toMatch(/not legal advice/i);
  });
  it('accepts a large template save well over the default 10kb body cap', async () => {
    const created = await request(app).post('/api/security/ir/templates').set('Cookie', adminCookie)
      .send({ name: 'Big template', incidentKindHint: 'generic', phases: [{ title: 'P', targetOffsetMinutes: 5, steps: [{ title: 'S', description: '' }] }] });
    expect(created.status).toBe(201);
    const bigDesc = 'x'.repeat(400);
    const phases = Array.from({ length: 8 }, (_, pi) => ({
      title: `Phase ${pi}`, targetOffsetMinutes: pi * 10,
      steps: Array.from({ length: 10 }, (_, si) => ({ title: `Step ${pi}-${si}`, description: bigDesc })),
    }));
    const payload = { name: 'Big template', incidentKindHint: 'generic', phases };
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(10 * 1024);
    const patched = await request(app).patch('/api/security/ir/templates/' + created.body.id).set('Cookie', adminCookie).send(payload);
    expect(patched.status).toBe(200);
    expect(patched.body.phases).toHaveLength(8);
  });
  it('company-scopes runbooks via the incident (operator cannot touch company B)', async () => {
    const tplId = (await request(app).get('/api/security/ir/templates').set('Cookie', adminCookie)).body[0].id;
    expect((await request(app).post('/api/security/ir/runbooks').set('Cookie', opCookie).send({ incidentId: incB.id, templateId: tplId })).status).toBe(404);
    const act = await request(app).post('/api/security/ir/runbooks').set('Cookie', adminCookie).send({ incidentId: incB.id, templateId: tplId });
    expect(act.status).toBe(201);
    expect((await request(app).get('/api/security/ir/runbooks?incidentId=' + incB.id).set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).patch(`/api/security/ir/runbooks/${act.body.id}/steps/0/0`).set('Cookie', opCookie).send({ status: 'done' })).status).toBe(404);
  });
});
