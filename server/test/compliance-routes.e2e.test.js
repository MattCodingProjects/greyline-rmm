import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let app, db, adminCookie, opCookie, coA, coB;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-comproute-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-comproute'; process.env.AGENT_KEY = 'x'; process.env.NODE_ENV = 'test';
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

describe('compliance routes', () => {
  it('requires auth', async () => {
    expect((await request(app).get('/api/security/compliance/attestation?companyId=' + coA.id)).status).toBe(401);
  });
  it('gets a default attestation, upserts it, and reads it back', async () => {
    const def = await request(app).get('/api/security/compliance/attestation?companyId=' + coA.id).set('Cookie', adminCookie);
    expect(def.status).toBe(200);
    expect(def.body.mfaEnforced).toBe(false);
    const put = await request(app).put('/api/security/compliance/attestation').set('Cookie', adminCookie).send({ companyId: coA.id, backupsTested: true, mfaEnforced: true, encryptionAtRest: true, awarenessTraining: true, notes: 'ok' });
    expect(put.status).toBe(200);
    expect(put.body.mfaEnforced).toBe(true);
    expect(put.body.attestedBy).toBe('admin@x.com');
  });
  it('returns a POPIA report DTO with 9 controls', async () => {
    const rep = await request(app).get('/api/security/compliance/popia?companyId=' + coA.id).set('Cookie', adminCookie);
    expect(rep.status).toBe(200);
    expect(rep.body.controls).toHaveLength(9);
    expect(['Strong', 'Reasonable', 'Needs attention']).toContain(rep.body.posture);
  });
  it('scopes by company (operator cannot see company B)', async () => {
    expect((await request(app).get('/api/security/compliance/attestation?companyId=' + coB.id).set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).get('/api/security/compliance/popia?companyId=' + coB.id).set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).put('/api/security/compliance/attestation').set('Cookie', opCookie).send({ companyId: coB.id, backupsTested: true })).status).toBe(404);
  });
  it('404s on attestation routes for a company that does not exist, even for admin', async () => {
    const bogusId = 'co-does-not-exist';
    expect((await request(app).get('/api/security/compliance/attestation?companyId=' + bogusId).set('Cookie', adminCookie)).status).toBe(404);
    expect((await request(app).put('/api/security/compliance/attestation').set('Cookie', adminCookie).send({ companyId: bogusId, backupsTested: true })).status).toBe(404);
  });
});
