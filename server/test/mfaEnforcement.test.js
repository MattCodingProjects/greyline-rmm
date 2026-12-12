import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let app, db, totp;
const ADMIN = 'admin-enf@x.com';
const OPER = 'oper-enf@x.com';
const PW = 'correct-horse-enforce';

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-enf-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-enf';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';
  process.env.ENFORCE_ADMIN_MFA = 'true'; // opt in to enforcement for this suite
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  totp = require('../totp.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: ADMIN, passwordHash: await hashPassword(PW), role: 'admin' });
  db.createUser({ email: OPER, passwordHash: await hashPassword(PW), role: 'operator', companyIds: [] });
  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));
});

function loginAs(email) {
  return request(app).post('/api/auth/login').send({ email, password: PW });
}

describe('MFA enrollment enforcement', () => {
  it('blocks an un-enrolled admin from fleet routes with 403 + code', async () => {
    const cookie = (await loginAs(ADMIN)).headers['set-cookie'][0];
    const res = await request(app).get('/api/clients').set('Cookie', cookie);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('mfa_enrollment_required');
  });

  it('blocks an un-enrolled operator from fleet routes', async () => {
    const cookie = (await loginAs(OPER)).headers['set-cookie'][0];
    const res = await request(app).get('/api/clients').set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('still allows the enrollment endpoints while restricted', async () => {
    const cookie = (await loginAs(ADMIN)).headers['set-cookie'][0];
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(200);
    expect((await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)).status).toBe(200);
  });

  it('allows fleet routes once the admin has enrolled MFA', async () => {
    const cookie = (await loginAs(ADMIN)).headers['set-cookie'][0];
    const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie);
    await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie)
      .send({ code: totp.totp(setup.body.secret) });
    const res = await request(app).get('/api/clients').set('Cookie', cookie);
    expect(res.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Direct middleware unit tests — call the function directly, no supertest.
// Orchestrator auth uses per-tenant hashed DB tokens (not a shared key) so
// a supertest bearer-token attempt cannot reliably exercise that branch.
// ---------------------------------------------------------------------------

const requireMfaEnrollment = require('../middleware/requireMfaEnrollment.js');

function invoke(user) {
  const req = { user };
  let statusCode = null, jsonBody = null, nexted = false;
  const res = {
    status(c) { statusCode = c; return this; },
    json(b) { jsonBody = b; return this; },
  };
  requireMfaEnrollment(req, res, () => { nexted = true; });
  return { statusCode, jsonBody, nexted };
}

describe('requireMfaEnrollment passthrough branches (enforcement on)', () => {
  it('passes an orchestrator identity through untouched', () => {
    const r = invoke({ role: 'orchestrator', companyId: 'co-1' });
    expect(r.nexted).toBe(true);
    expect(r.statusCode).toBeNull();
  });

  it('passes an admin who already has MFA enabled', () => {
    const r = invoke({ role: 'admin', mfaEnabled: true });
    expect(r.nexted).toBe(true);
    expect(r.statusCode).toBeNull();
  });

  it('does not gate when req.user is absent (requireAuth handles 401)', () => {
    const r = invoke(undefined);
    expect(r.nexted).toBe(true);
    expect(r.statusCode).toBeNull();
  });

  it('still blocks an un-enrolled admin (sanity)', () => {
    const r = invoke({ role: 'admin', mfaEnabled: false });
    expect(r.nexted).toBe(false);
    expect(r.statusCode).toBe(403);
    expect(r.jsonBody.code).toBe('mfa_enrollment_required');
  });

  it('still blocks an un-enrolled operator (sanity)', () => {
    const r = invoke({ role: 'operator', mfaEnabled: false });
    expect(r.nexted).toBe(false);
    expect(r.statusCode).toBe(403);
    expect(r.jsonBody.code).toBe('mfa_enrollment_required');
  });
});

// ---------------------------------------------------------------------------
// Unit tests for the exported mfaEnrollmentRequired predicate.
// This is the shared function used by both the HTTP middleware and the
// dashboard websocket auth to ensure both planes enforce the identical rule.
// ---------------------------------------------------------------------------

const { mfaEnrollmentRequired } = requireMfaEnrollment;

describe('mfaEnrollmentRequired predicate (enforcement on)', () => {
  it('returns true for an admin without MFA enrolled', () => {
    expect(mfaEnrollmentRequired({ role: 'admin', mfaEnabled: false })).toBe(true);
  });

  it('returns false for an admin with MFA already enrolled', () => {
    expect(mfaEnrollmentRequired({ role: 'admin', mfaEnabled: true })).toBe(false);
  });

  it('returns true for an operator without MFA enrolled', () => {
    expect(mfaEnrollmentRequired({ role: 'operator', mfaEnabled: false })).toBe(true);
  });

  it('returns false for an orchestrator (service role, never enrolled)', () => {
    expect(mfaEnrollmentRequired({ role: 'orchestrator' })).toBe(false);
  });

  it('returns false when user is undefined', () => {
    expect(mfaEnrollmentRequired(undefined)).toBe(false);
  });
});
