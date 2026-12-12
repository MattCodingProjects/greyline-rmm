import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let requireScope;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-routepolicy-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-routepolicy';
  process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../middleware/scope.js', '../middleware/requireMfaEnrollment.js', '../middleware/routePolicy.js']) {
    try { delete require.cache[require.resolve(m)]; } catch {}
  }
  ({ requireScope } = require('../middleware/routePolicy.js'));
});

// Minimal express-style harness: call the middleware with a fake req/res.
function run(mw, req) {
  let statusCode = 200, body, nexted = false;
  const res = {
    status(c) { statusCode = c; return this; },
    json(b) { body = b; return this; },
  };
  mw(req, res, () => { nexted = true; });
  return { statusCode, body, nexted };
}

describe('requireScope — policy validation', () => {
  it('throws on an unknown access value', () => {
    expect(() => requireScope({ access: 'bogus' })).toThrow(/access/);
  });
  it('throws when a public/self policy also sets role/scope/mfa', () => {
    expect(() => requireScope({ access: 'public', role: 'admin' })).toThrow();
    expect(() => requireScope({ access: 'self', mfa: 'required' })).toThrow();
  });
  it('throws when a scope has neither or both of param/list', () => {
    expect(() => requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client' } })).toThrow();
    expect(() => requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', param: 'id', list: true } })).toThrow();
  });
  it('tags the returned middleware with the policy', () => {
    const p = { access: 'public' };
    expect(requireScope(p).__policy).toBe(p);
  });
});

describe('requireScope — enforcement', () => {
  it('public passes anonymous through', () => {
    const r = run(requireScope({ access: 'public' }), {});
    expect(r.nexted).toBe(true);
  });
  it('self passes through and enforces nothing', () => {
    const r = run(requireScope({ access: 'self' }), {});
    expect(r.nexted).toBe(true);
  });
  it('session rejects the orchestrator bearer with 401', () => {
    const r = run(requireScope({ access: 'session', role: 'any', mfa: 'exempt' }), { user: { role: 'orchestrator', companyId: 'co-a' } });
    expect(r.statusCode).toBe(401);
    expect(r.nexted).toBe(false);
  });
  it('session with no user is 401', () => {
    const r = run(requireScope({ access: 'session', role: 'any', mfa: 'exempt' }), {});
    expect(r.statusCode).toBe(401);
  });
  it('role:admin 403s a non-admin', () => {
    const r = run(requireScope({ access: 'session', role: 'admin', mfa: 'exempt' }), { user: { role: 'operator', companyIds: [] } });
    expect(r.statusCode).toBe(403);
    expect(r.body).toMatchObject({ error: 'admin required' });
  });
  it('scope param 404s an out-of-scope client and passes an in-scope one', () => {
    const pol = requireScope({ access: 'session', role: 'any', mfa: 'exempt', scope: { resource: 'client', param: 'id' } });
    const op = { role: 'operator', companyIds: ['co-a'] };
    // scope.js uses db.getAllClients(); seed one via db
    const db = require('../db.js');
    db.upsertClient({ id: 'cl-a', companyId: 'co-a', name: 'A' });
    db.upsertClient({ id: 'cl-b', companyId: 'co-b', name: 'B' });
    expect(run(pol, { user: op, params: { id: 'cl-b' } }).statusCode).toBe(404);
    expect(run(pol, { user: op, params: { id: 'cl-a' } }).nexted).toBe(true);
  });
  it('scope list injects req.allowedClientIds and calls next', () => {
    const pol = requireScope({ access: 'session', role: 'any', mfa: 'exempt', scope: { resource: 'client', list: true } });
    const req = { user: { role: 'admin' } };
    const r = run(pol, req);
    expect(r.nexted).toBe(true);
    expect(req.allowedClientIds).toBeNull(); // admin unrestricted
  });
  it('mfa:required 403s an un-enrolled enforced-role user', () => {
    process.env.ENFORCE_ADMIN_MFA = 'true';
    for (const m of ['../middleware/requireMfaEnrollment.js', '../middleware/routePolicy.js']) delete require.cache[require.resolve(m)];
    ({ requireScope } = require('../middleware/routePolicy.js'));
    const r = run(requireScope({ access: 'session', role: 'any', mfa: 'required' }), { user: { role: 'admin', mfaEnabled: false } });
    expect(r.statusCode).toBe(403);
    expect(r.body).toMatchObject({ code: 'mfa_enrollment_required' });
    delete process.env.ENFORCE_ADMIN_MFA;
  });
});

import express from 'express';

describe('assertAllRoutesPolicied', () => {
  let assertAllRoutesPolicied, _collectRoutes;
  beforeEach(() => {
    ({ requireScope, assertAllRoutesPolicied, _collectRoutes } = require('../middleware/routePolicy.js'));
  });

  it('collects routes with policied=true only when a handler is tagged', () => {
    const app = express();
    const r = express.Router();
    r.get('/tagged', requireScope({ access: 'public' }), (_q, s) => s.end());
    r.get('/untagged', (_q, s) => s.end());
    app.use('/api/x', r);
    const routes = _collectRoutes(app);
    const tagged = routes.find(x => x.path === '/api/x/tagged');
    const untagged = routes.find(x => x.path === '/api/x/untagged');
    expect(tagged.policied).toBe(true);
    expect(untagged.policied).toBe(false);
  });

  it('throws listing the uncovered route, unless it is allowlisted', () => {
    const app = express();
    const r = express.Router();
    r.get('/untagged', (_q, s) => s.end());
    app.use('/api/x', r);
    expect(() => assertAllRoutesPolicied(app, { allowlist: new Set() })).toThrow(/GET \/api\/x\/untagged/);
    expect(() => assertAllRoutesPolicied(app, { allowlist: new Set(['GET /api/x/untagged']) })).not.toThrow();
  });

  it('passes when every route is tagged', () => {
    const app = express();
    const r = express.Router();
    r.get('/a', requireScope({ access: 'public' }), (_q, s) => s.end());
    r.post('/b', requireScope({ access: 'public' }), (_q, s) => s.end());
    app.use('/api/x', r);
    expect(() => assertAllRoutesPolicied(app, { allowlist: new Set() })).not.toThrow();
  });
});
