import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function mkRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

const LEGACY_TOK = 'orchestrator-legacy-token-do-not-use-in-prod';

let requireAuth, db, hashAgentToken;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-orch-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-orch';
  // Transition-only legacy fallback (removed in action-authz Phase 2 Task 5):
  process.env.ORCHESTRATOR_TOKEN = LEGACY_TOK;
  process.env.ORCHESTRATOR_LEGACY_COMPANY_ID = 'co-legacy';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  delete require.cache[require.resolve('../middleware/requireAuth.js')];
  db = require('../db.js');
  ({ hashAgentToken } = require('../auth.js'));
  requireAuth = require('../middleware/requireAuth.js');
});

function actionsReq(authToken, { cookies = {}, originalUrl = '/api/actions/' } = {}) {
  return {
    cookies,
    headers: authToken ? { authorization: `Bearer ${authToken}` } : {},
    baseUrl: '/api/actions',
    path: '/',
    originalUrl,
  };
}

describe('orchestrator bearer auth (per-tenant tokens)', () => {
  it('resolves a per-tenant token to an orchestrator user with companyId', () => {
    db.createOrchestratorToken({ companyId: 'co-acme', tokenHash: hashAgentToken('tok-acme') });
    const req = actionsReq('tok-acme');
    const res = mkRes();
    let nextCalled = false;
    requireAuth(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
    expect(req.user).toMatchObject({ role: 'orchestrator', type: 'orchestrator', companyId: 'co-acme' });
    expect(req.sessionId).toBe(null);
  });

  it('accepts a per-tenant token on /api/actions subpaths', () => {
    db.createOrchestratorToken({ companyId: 'co-acme', tokenHash: hashAgentToken('tok-acme') });
    const req = actionsReq('tok-acme', { originalUrl: '/api/actions/anything' });
    const res = mkRes();
    let nextCalled = false;
    requireAuth(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
  });

  it('rejects a revoked per-tenant token', () => {
    const rec = db.createOrchestratorToken({ companyId: 'co-acme', tokenHash: hashAgentToken('tok-rev') });
    db.revokeOrchestratorToken(rec.id);
    const req = actionsReq('tok-rev');
    const res = mkRes();
    let nextCalled = false;
    requireAuth(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it('rejects an unknown bearer token', () => {
    const req = actionsReq('totally-unknown-token');
    const res = mkRes();
    let nextCalled = false;
    requireAuth(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it('rejects a valid per-tenant token on non-/api/actions paths', () => {
    db.createOrchestratorToken({ companyId: 'co-acme', tokenHash: hashAgentToken('tok-acme') });
    const req = actionsReq('tok-acme', { originalUrl: '/api/clients/' });
    req.baseUrl = '/api/clients';
    const res = mkRes();
    let nextCalled = false;
    requireAuth(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it('rejects the retired legacy env token (god-token retired)', () => {
    const req = actionsReq(LEGACY_TOK);
    const res = mkRes();
    let nextCalled = false;
    requireAuth(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it('cookie session wins over a bearer token', () => {
    const { createSession } = require('../auth.js');
    const u = db.createUser({ email: 'cookie-wins@x.com', passwordHash: 'x', role: 'admin' });
    const { sessionId } = createSession(u.id);
    db.createOrchestratorToken({ companyId: 'co-acme', tokenHash: hashAgentToken('tok-acme') });
    const req = actionsReq('tok-acme', { cookies: { sid: sessionId } });
    const res = mkRes();
    let nextCalled = false;
    requireAuth(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
    expect(req.user.id).toBe(u.id);
  });
});
