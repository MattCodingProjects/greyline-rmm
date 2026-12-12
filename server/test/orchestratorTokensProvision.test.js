import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const PROV_KEY = 'test-provision-key-abc123';
let db, auth, router, hashAgentToken, createSession, assertCanActOn;
let COMPANY_ID, TENANT_ID, AUDIT_FILE;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/orchestrator-tokens', router);
  return app;
}
function adminSession() {
  const u = db.createUser({ email: 'admin@test.com', passwordHash: 'x', role: 'admin' });
  const { sessionId } = createSession(u.id);
  return { user: u, cookie: `sid=${sessionId}` };
}
function operatorSession() {
  const u = db.createUser({ email: 'op@test.com', passwordHash: 'x', role: 'operator' });
  const { sessionId } = createSession(u.id);
  return { user: u, cookie: `sid=${sessionId}` };
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-otp-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-otp';
  process.env.NODE_ENV = 'test';
  AUDIT_FILE = path.join(tmp, 'audit.log');
  process.env.AUDIT_LOG_FILE = AUDIT_FILE;
  process.env.PROVISION_API_KEY = PROV_KEY;
  delete process.env.ENFORCE_ADMIN_MFA;

  for (const m of ['../db.js', '../auth.js', '../middleware/requireMfaEnrollment.js',
                   '../routes/orchestratorTokens.js', '../routes/actions.js']) {
    delete require.cache[require.resolve(m)];
  }
  db = require('../db.js');
  auth = require('../auth.js');
  ({ hashAgentToken, createSession } = auth);
  router = require('../routes/orchestratorTokens.js');
  ({ assertCanActOn } = require('../routes/actions.js'));

  const company = db.createCompany({ name: 'Acme Corp' });
  COMPANY_ID = company.id;
  TENANT_ID = 't-acme-1';
  db.updateCompany(COMPANY_ID, { psrTenantId: TENANT_ID });
});

afterEach(() => { delete process.env.ENFORCE_ADMIN_MFA; });

describe('auth (requireProvisionAuth)', () => {
  it('401 with no auth', async () => {
    const res = await request(makeApp()).post('/api/orchestrator-tokens').send({ companyId: COMPANY_ID });
    expect(res.status).toBe(401);
  });
  it('401 with a wrong bearer', async () => {
    const res = await request(makeApp()).post('/api/orchestrator-tokens')
      .set('Authorization', 'Bearer nope').send({ companyId: COMPANY_ID });
    expect(res.status).toBe(401);
  });
  it('201 with the provision bearer', async () => {
    const res = await request(makeApp()).post('/api/orchestrator-tokens')
      .set('Authorization', `Bearer ${PROV_KEY}`).send({ companyId: COMPANY_ID });
    expect(res.status).toBe(201);
  });
  it('201 with an admin session', async () => {
    const { cookie } = adminSession();
    const res = await request(makeApp()).post('/api/orchestrator-tokens')
      .set('Cookie', cookie).send({ companyId: COMPANY_ID });
    expect(res.status).toBe(201);
  });
  it('403 for a non-admin session', async () => {
    const { cookie } = operatorSession();
    const res = await request(makeApp()).post('/api/orchestrator-tokens')
      .set('Cookie', cookie).send({ companyId: COMPANY_ID });
    expect(res.status).toBe(403);
  });
  it('403 for an admin session when MFA is enforced but not enrolled', async () => {
    process.env.ENFORCE_ADMIN_MFA = 'true';
    const { cookie } = adminSession(); // mfaEnabled not set
    const res = await request(makeApp()).post('/api/orchestrator-tokens')
      .set('Cookie', cookie).send({ companyId: COMPANY_ID });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('mfa_enrollment_required');
  });
  it('bearer path is disabled when PROVISION_API_KEY is unset (falls through to 401)', async () => {
    delete process.env.PROVISION_API_KEY;
    const res = await request(makeApp()).post('/api/orchestrator-tokens')
      .set('Authorization', `Bearer ${PROV_KEY}`).send({ companyId: COMPANY_ID });
    expect(res.status).toBe(401);
  });
  it('201 with the provision bearer even when MFA enforcement is on', async () => {
    process.env.ENFORCE_ADMIN_MFA = 'true';
    const res = await request(makeApp()).post('/api/orchestrator-tokens')
      .set('Authorization', `Bearer ${PROV_KEY}`).send({ companyId: COMPANY_ID });
    expect(res.status).toBe(201);
  });
});

describe('POST /api/orchestrator-tokens (mint)', () => {
  const post = (body) => request(makeApp()).post('/api/orchestrator-tokens')
    .set('Authorization', `Bearer ${PROV_KEY}`).send(body);

  it('mints and returns plaintext once + both map entries', async () => {
    const res = await post({ companyId: COMPANY_ID, label: 'HQ' });
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.tokenId).toBeDefined();
    expect(res.body.companyName).toBe('Acme Corp');
    expect(res.body.psrTenantId).toBe(TENANT_ID);
    expect(res.body.chatbotEntry).toEqual({ tenantId: TENANT_ID, token: res.body.token });
    expect(res.body.psrEntry).toEqual({ companyId: COMPANY_ID, token: res.body.token });
    expect(res.body.warning).toBeUndefined();
  });

  it('the minted token resolves to the right company and scopes dispatch', async () => {
    const res = await post({ companyId: COMPANY_ID });
    const rec = db.getOrchestratorTokenByHash(hashAgentToken(res.body.token));
    expect(rec).toBeDefined();
    expect(rec.companyId).toBe(COMPANY_ID);

    // Scope proof via the real production authz function.
    db.upsertClient({ id: 'c-in', companyId: COMPANY_ID });
    db.upsertClient({ id: 'c-out', companyId: 'other-co' });
    const orchUser = { role: 'orchestrator', companyId: COMPANY_ID };
    expect(assertCanActOn(orchUser, db.getClient('c-in')).ok).toBe(true);
    expect(assertCanActOn(orchUser, db.getClient('c-out')).ok).not.toBe(true);
  });

  it('404 for an unknown company', async () => {
    const res = await post({ companyId: 'no-such-company' });
    expect(res.status).toBe(404);
  });

  it('400 when companyId is missing', async () => {
    const res = await post({});
    expect(res.status).toBe(400);
  });

  it('mints for a company with no PSR tenant → chatbotEntry null + warning', async () => {
    const bare = db.createCompany({ name: 'NoTenant Ltd' });
    const res = await post({ companyId: bare.id });
    expect(res.status).toBe(201);
    expect(res.body.psrTenantId).toBeNull();
    expect(res.body.chatbotEntry).toBeNull();
    expect(res.body.psrEntry).toEqual({ companyId: bare.id, token: res.body.token });
    expect(res.body.warning).toMatch(/PSR tenant/);
  });

  it('writes an orchestrator_token_minted audit line (no plaintext)', async () => {
    const res = await post({ companyId: COMPANY_ID });
    await vi.waitFor(() => {
      const log = fs.readFileSync(AUDIT_FILE, 'utf8');
      expect(log).toMatch(/orchestrator_token_minted/);
      expect(log).toContain(`companyId=${COMPANY_ID}`);
      expect(log).not.toContain(res.body.token); // plaintext never audited
    });
  });
});

describe('GET /status', () => {
  const get = () => request(makeApp()).get('/api/orchestrator-tokens/status')
    .set('Authorization', `Bearer ${PROV_KEY}`);

  it('flags a tenant-having company with no token as needsProvisioning', async () => {
    const res = await get();
    const row = res.body.companies.find(c => c.companyId === COMPANY_ID);
    expect(row).toMatchObject({ psrTenantId: TENANT_ID, activeTokenCount: 0, needsProvisioning: true });
  });

  it('clears needsProvisioning once a token exists', async () => {
    await request(makeApp()).post('/api/orchestrator-tokens')
      .set('Authorization', `Bearer ${PROV_KEY}`).send({ companyId: COMPANY_ID });
    const res = await get();
    const row = res.body.companies.find(c => c.companyId === COMPANY_ID);
    expect(row.activeTokenCount).toBe(1);
    expect(row.needsProvisioning).toBe(false);
  });

  it('never flags a company without a PSR tenant', async () => {
    const bare = db.createCompany({ name: 'NoTenant Ltd' });
    const res = await get();
    const row = res.body.companies.find(c => c.companyId === bare.id);
    expect(row.needsProvisioning).toBe(false);
  });
});

describe('DELETE /:id', () => {
  it('revokes a token and status re-flags the company', async () => {
    const mint = await request(makeApp()).post('/api/orchestrator-tokens')
      .set('Authorization', `Bearer ${PROV_KEY}`).send({ companyId: COMPANY_ID });
    const del = await request(makeApp()).delete(`/api/orchestrator-tokens/${mint.body.tokenId}`)
      .set('Authorization', `Bearer ${PROV_KEY}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true, id: mint.body.tokenId });

    const status = await request(makeApp()).get('/api/orchestrator-tokens/status')
      .set('Authorization', `Bearer ${PROV_KEY}`);
    expect(status.body.companies.find(c => c.companyId === COMPANY_ID).needsProvisioning).toBe(true);
  });

  it('404 for an unknown token id', async () => {
    const res = await request(makeApp()).delete('/api/orchestrator-tokens/no-such-id')
      .set('Authorization', `Bearer ${PROV_KEY}`);
    expect(res.status).toBe(404);
  });
});

describe('GET / (metadata list)', () => {
  it('lists token metadata without hashes', async () => {
    await request(makeApp()).post('/api/orchestrator-tokens')
      .set('Authorization', `Bearer ${PROV_KEY}`).send({ companyId: COMPANY_ID });
    const res = await request(makeApp()).get('/api/orchestrator-tokens')
      .set('Authorization', `Bearer ${PROV_KEY}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body[0].companyId).toBe(COMPANY_ID);
    expect(res.body[0].tokenHash).toBeUndefined();
  });
});
