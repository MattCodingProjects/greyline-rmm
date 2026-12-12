import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';

const require = createRequire(import.meta.url);
const ec = require('../enrollmentCodes.js');

const RAW_CODE = 'GRY-ABCD-EF12';

let app, db, psrClient;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-onboard-code-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-onboard-code';
  process.env.AGENT_KEY = 'boot-key-xyz';

  for (const m of ['../db.js', '../psrClient.js', '../routes/agents.js']) {
    delete require.cache[require.resolve(m)];
  }

  psrClient = require('../psrClient.js');
  vi.spyOn(psrClient, 'registerIdentity').mockResolvedValue({ tenantId: 't-acme', personId: 'p-1' });

  const express = require('express');
  db = require('../db.js');
  app = express();
  app.use(express.json());
  app.use('/api/agents', require('../routes/agents.js'));
});

/** Seed the fresh DB with a code pointing to the given companyId. */
function seedCode(companyId, opts = {}) {
  return db.createEnrollmentCode({
    codeHash: ec.hashEnrollmentCode(RAW_CODE),
    companyId,
    companyName: 'Seeded Co',
    maxUses: opts.maxUses ?? 10,
    expiresAt: opts.expiresAt ?? (Date.now() + 86_400_000),
    createdBy: 'test',
  });
}

const BASE = { enrollmentCode: RAW_CODE, clientId: 'c-dev-1', personName: 'Sam', phone: '+27821234567' };

describe('POST /api/agents/onboard — enrollment code path', () => {
  it('valid code: derives company from code, ignores client-sent company, issues token, usedCount → 1', async () => {
    const co = db.createCompany({ name: 'Real Corp' });
    seedCode(co.id);

    const res = await request(app).post('/api/agents/onboard').send({
      ...BASE,
      company: 'ATTACKER-CO', // must be silently ignored
    });

    expect(res.status).toBe(200);
    expect(res.body.companyId).toBe(co.id);
    expect(res.body.companyName).toBe('Real Corp');
    expect(res.body.token).toMatch(/^[0-9a-f]{64}$/);

    const client = db.getClient('c-dev-1');
    expect(client).toBeTruthy();
    expect(client.companyId).toBe(co.id);                  // code's company, not body's
    expect(db.getCompanyByName('ATTACKER-CO')).toBeNull(); // attacker company never created

    const codes = db.listEnrollmentCodes();
    expect(codes[0].usedCount).toBe(1);
  });

  it('re-onboard of same clientId does not consume another use', async () => {
    const co = db.createCompany({ name: 'Real Corp' });
    seedCode(co.id);

    const r1 = await request(app).post('/api/agents/onboard').send(BASE);
    expect(r1.status).toBe(200);

    const r2 = await request(app).post('/api/agents/onboard').send(BASE);
    expect(r2.status).toBe(200);

    expect(db.listEnrollmentCodes()[0].usedCount).toBe(1); // still 1 after two onboards
  });

  it('rejects not_found code with 401', async () => {
    const res = await request(app).post('/api/agents/onboard').send({
      ...BASE,
      enrollmentCode: 'GRY-XXXX-XXXX',
    });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/not.found/i);
  });

  it('rejects expired code with 401', async () => {
    const co = db.createCompany({ name: 'Real Corp' });
    seedCode(co.id, { expiresAt: Date.now() - 1_000 });

    const res = await request(app).post('/api/agents/onboard').send(BASE);
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/expired/i);
  });

  it('rejects exhausted code with 401', async () => {
    const co = db.createCompany({ name: 'Real Corp' });
    seedCode(co.id, { maxUses: 1 });

    // First device exhausts the single use
    await request(app).post('/api/agents/onboard').send(BASE);

    // Second DIFFERENT device should be rejected
    const res = await request(app).post('/api/agents/onboard').send({
      ...BASE,
      clientId: 'c-dev-2',
      phone: '+27821234568',
    });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/exhausted/i);
  });

  it('rejects revoked code with 401', async () => {
    const co = db.createCompany({ name: 'Real Corp' });
    const codeRec = seedCode(co.id);
    db.revokeEnrollmentCode(codeRec.id);

    const res = await request(app).post('/api/agents/onboard').send(BASE);
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/revoked/i);
  });

  it('returns 400 when the code company no longer exists', async () => {
    seedCode('nonexistent-company-id'); // valid code, phantom companyId

    const res = await request(app).post('/api/agents/onboard').send(BASE);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/company/i);
  });

  it('validates clientId, personName, phone on the code path', async () => {
    const co = db.createCompany({ name: 'Real Corp' });
    seedCode(co.id);

    // Missing personName
    let res = await request(app).post('/api/agents/onboard').send({
      enrollmentCode: RAW_CODE, clientId: 'c-x', phone: '+27821234567',
    });
    expect(res.status).toBe(400);

    // Malformed phone (not E.164)
    res = await request(app).post('/api/agents/onboard').send({
      enrollmentCode: RAW_CODE, clientId: 'c-x', personName: 'Bob', phone: '0821234567',
    });
    expect(res.status).toBe(400);

    // Missing clientId
    res = await request(app).post('/api/agents/onboard').send({
      enrollmentCode: RAW_CODE, personName: 'Bob', phone: '+27821234567',
    });
    expect(res.status).toBe(400);
  });

  it('does not require bootstrapKey on the code path', async () => {
    const co = db.createCompany({ name: 'Real Corp' });
    seedCode(co.id);

    // Explicitly send with no bootstrapKey field
    const { bootstrapKey: _unused, ...bodyWithoutKey } = { bootstrapKey: undefined, ...BASE };
    const res = await request(app).post('/api/agents/onboard').send(bodyWithoutKey);
    expect(res.status).toBe(200);
  });
});
