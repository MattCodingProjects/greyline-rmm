import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
let router;
let COMPANY_ID;

const ADMIN_USER  = { id: 'u-admin', role: 'admin',    email: 'admin@test.com' };
const OPER_USER   = { id: 'u-op',    role: 'operator', email: 'op@test.com' };

function appWith(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/api/enrollment-codes', router);
  return app;
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-ecr-'));
  process.env.DB_FILE       = path.join(tmp, 'greyline.json');
  process.env.DB_KEY        = 'test-db-key-ecr';
  process.env.NODE_ENV      = 'test';
  process.env.AUDIT_LOG_FILE = path.join(tmp, 'audit.log');

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../routes/enrollmentCodes.js')];

  db = require('../db.js');
  router = require('../routes/enrollmentCodes.js');

  // Seed one company to use across tests
  const company = db.createCompany({ name: 'Acme Corp', contactName: 'A', contactEmail: 'a@acme.com' });
  COMPANY_ID = company.id;
});

// ── Auth gate ──────────────────────────────────────────────────────────────

describe('role gate', () => {
  it('returns 403 for a non-admin on POST', async () => {
    const res = await request(appWith(OPER_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 10, ttlHours: 24 });
    expect(res.status).toBe(403);
  });

  it('returns 403 for a non-admin on GET', async () => {
    const res = await request(appWith(OPER_USER)).get('/api/enrollment-codes');
    expect(res.status).toBe(403);
  });

  it('returns 403 for a non-admin on DELETE', async () => {
    const res = await request(appWith(OPER_USER)).delete('/api/enrollment-codes/any-id');
    expect(res.status).toBe(403);
  });
});

// ── Input validation ───────────────────────────────────────────────────────

describe('input validation', () => {
  it('rejects maxUses above cap (500)', async () => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 9999, ttlHours: 24 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/maxUses/);
  });

  it('rejects maxUses of 0', async () => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 0, ttlHours: 24 });
    expect(res.status).toBe(400);
  });

  it('rejects non-integer maxUses', async () => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 1.5, ttlHours: 24 });
    expect(res.status).toBe(400);
  });

  it('rejects ttlHours above cap (720)', async () => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 10, ttlHours: 9999 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/ttlHours/);
  });

  it('rejects ttlHours of 0', async () => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 10, ttlHours: 0 });
    expect(res.status).toBe(400);
  });

  it('rejects unknown companyId', async () => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: 'no-such-company', maxUses: 10, ttlHours: 24 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/companyId/);
  });

  it('rejects a label longer than 128 chars', async () => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 10, ttlHours: 24, label: 'x'.repeat(129) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/label/);
  });
});

// ── Boundary edges (caps are inclusive) ──────────────────────────────────────

describe('boundary validation', () => {
  // Valid edges → 201
  it.each([
    ['maxUses=1',     { maxUses: 1,   ttlHours: 24 }],
    ['maxUses=500',   { maxUses: 500, ttlHours: 24 }],
    ['ttlHours=1',    { maxUses: 10,  ttlHours: 1 }],
    ['ttlHours=720',  { maxUses: 10,  ttlHours: 720 }],
  ])('accepts %s (201)', async (_name, body) => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, ...body });
    expect(res.status).toBe(201);
  });

  // Invalid edges → 400
  it.each([
    ['maxUses=0',     { maxUses: 0,   ttlHours: 24 }],
    ['maxUses=501',   { maxUses: 501, ttlHours: 24 }],
    ['ttlHours=0',    { maxUses: 10,  ttlHours: 0 }],
    ['ttlHours=721',  { maxUses: 10,  ttlHours: 721 }],
  ])('rejects %s (400)', async (_name, body) => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, ...body });
    expect(res.status).toBe(400);
  });
});

// ── Happy-path generate ────────────────────────────────────────────────────

describe('POST /api/enrollment-codes (generate)', () => {
  it('returns 201 with a GRY- code and a hashless record', async () => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 10, ttlHours: 48, label: 'HQ' });

    expect(res.status).toBe(201);
    expect(res.body.code).toMatch(/^GRY-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(res.body.record).toBeDefined();
    expect(res.body.record.codeHash).toBeUndefined();
    expect(res.body.record.companyId).toBe(COMPANY_ID);
    expect(res.body.record.companyName).toBe('Acme Corp');
    expect(res.body.record.label).toBe('HQ');
    expect(res.body.record.maxUses).toBe(10);
    expect(res.body.record.usedCount).toBe(0);
    expect(res.body.record.status).toBe('active');
    expect(res.body.record.id).toBeDefined();
  });

  it('works without a label (label defaults to null)', async () => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 5, ttlHours: 1 });

    expect(res.status).toBe(201);
    expect(res.body.record.label).toBeNull();
  });

  it('does NOT return the raw code in the record (only in body.code)', async () => {
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 1, ttlHours: 1 });

    expect(res.status).toBe(201);
    // codeHash must be absent from the record view
    expect(res.body.record.codeHash).toBeUndefined();
  });

  it('sets a future expiresAt based on ttlHours', async () => {
    const before = Date.now();
    const res = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 1, ttlHours: 24 });
    const after = Date.now();

    expect(res.status).toBe(201);
    const exp = res.body.record.expiresAt;
    expect(exp).toBeGreaterThanOrEqual(before + 24 * 3600_000 - 1000);
    expect(exp).toBeLessThanOrEqual(after  + 24 * 3600_000 + 1000);
  });
});

// ── List ───────────────────────────────────────────────────────────────────

describe('GET /api/enrollment-codes (list)', () => {
  it('returns an empty array when no codes exist', async () => {
    const res = await request(appWith(ADMIN_USER)).get('/api/enrollment-codes');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('lists generated codes with computed status and no codeHash', async () => {
    await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 10, ttlHours: 24, label: 'Site A' });

    const res = await request(appWith(ADMIN_USER)).get('/api/enrollment-codes');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);

    const rec = res.body[0];
    expect(rec.codeHash).toBeUndefined();
    expect(rec.status).toBe('active');
    expect(rec.label).toBe('Site A');
    expect(rec.companyId).toBe(COMPANY_ID);
  });

  it('shows status=expired for an already-expired record', async () => {
    // Create a record directly via db with a past expiresAt to exercise the expired branch
    const ec = require('../enrollmentCodes.js');
    db.createEnrollmentCode({
      codeHash: ec.hashEnrollmentCode('GRY-FAKE-CODE'),
      companyId: COMPANY_ID, companyName: 'Acme Corp',
      label: 'expired-test', maxUses: 5,
      expiresAt: Date.now() - 1000, // already expired
      createdBy: 'u-admin',
    });

    const list = await request(appWith(ADMIN_USER)).get('/api/enrollment-codes');
    const expiredRec = list.body.find(r => r.label === 'expired-test');
    expect(expiredRec).toBeDefined();
    expect(expiredRec.status).toBe('expired');
  });

  it('shows status=exhausted when usedCount has reached maxUses', async () => {
    // Create a record directly via db that is fully consumed (usedCount >= maxUses)
    const ec = require('../enrollmentCodes.js');
    const rec = db.createEnrollmentCode({
      codeHash: ec.hashEnrollmentCode('GRY-USED-CODE'),
      companyId: COMPANY_ID, companyName: 'Acme Corp',
      label: 'exhausted-test', maxUses: 1,
      expiresAt: Date.now() + 3600_000, // still valid in time
      createdBy: 'u-admin',
    });
    // Consume its single use so usedCount (1) >= maxUses (1)
    db.consumeEnrollmentCodeUse(rec.id);

    const list = await request(appWith(ADMIN_USER)).get('/api/enrollment-codes');
    const exhaustedRec = list.body.find(r => r.label === 'exhausted-test');
    expect(exhaustedRec).toBeDefined();
    expect(exhaustedRec.usedCount).toBe(1);
    expect(exhaustedRec.status).toBe('exhausted');
  });
});

// ── Revoke ─────────────────────────────────────────────────────────────────

describe('DELETE /api/enrollment-codes/:id (revoke)', () => {
  it('revokes a code and list shows status=revoked afterwards', async () => {
    // Generate
    const post = await request(appWith(ADMIN_USER))
      .post('/api/enrollment-codes')
      .send({ companyId: COMPANY_ID, maxUses: 10, ttlHours: 24 });
    expect(post.status).toBe(201);
    const id = post.body.record.id;

    // Confirm active
    const list1 = await request(appWith(ADMIN_USER)).get('/api/enrollment-codes');
    expect(list1.body.find(r => r.id === id).status).toBe('active');

    // Revoke
    const del = await request(appWith(ADMIN_USER)).delete(`/api/enrollment-codes/${id}`);
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);
    expect(del.body.id).toBe(id);

    // Confirm revoked
    const list2 = await request(appWith(ADMIN_USER)).get('/api/enrollment-codes');
    expect(list2.body.find(r => r.id === id).status).toBe('revoked');
  });

  it('returns 404 when revoking a non-existent id', async () => {
    const res = await request(appWith(ADMIN_USER)).delete('/api/enrollment-codes/no-such-id');
    expect(res.status).toBe(404);
  });
});
