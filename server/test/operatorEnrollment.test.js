import { it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, authRoute, totp, userId, createSession, mfaSecret;
function appAs() {
  const app = express();
  app.use(express.json());
  app.use(require('cookie-parser')());
  app.use('/api/auth', authRoute);
  return app;
}
// Enrolling a signing key now requires a single-use MFA step-up (see
// securitySigningKeyStepUp.test.js). `off` shifts to an adjacent 30s window so two
// enrollments in one test use distinct codes (a single code can't be reused).
function code(off = 0) { return totp.totp(mfaSecret, Date.now() / 1000 + off); }

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-openroll-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-openroll';
  process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../routes/auth.js', '../middleware/requireAuth.js', '../auth.js', '../totp.js']) delete require.cache[require.resolve(m)];
  db = require('../db.js');
  const auth = require('../auth.js');
  totp = require('../totp.js');
  createSession = auth.createSession;
  authRoute = require('../routes/auth.js');
  userId = db.createUser({ email: 'op@x.com', passwordHash: 'h', role: 'operator' }).id;
  mfaSecret = totp.generateSecret();
  db.updateUserMfa(userId, { mfaEnabled: true, mfaSecret });
  // Both enroll (POST) and revoke (DELETE) now require a single-use MFA step-up.
  // The real ±1-window consumption is covered by securitySigningKeyStepUp.test.js;
  // here we exercise enroll/list/revoke LOGIC, so accept any code (multi-key tests
  // would otherwise exhaust the 3 codes valid at a single instant).
  vi.spyOn(totp, 'consumeTotp').mockReturnValue(true);
});

it('enrolls, lists, and revokes a signing key for the caller', async () => {
  const app = appAs();
  const { sessionId } = createSession(userId);
  const post = await request(app)
    .post('/api/auth/signing-keys')
    .set('Cookie', `sid=${sessionId}`)
    .send({ pub: 'PUB', keyId: 'k1', label: 'Chrome', mfaCode: code() });
  expect(post.status).toBe(201);
  expect(post.body.keyId).toBe('k1');

  const list = await request(app)
    .get('/api/auth/signing-keys')
    .set('Cookie', `sid=${sessionId}`);
  expect(list.status).toBe(200);
  expect(list.body.map(k => k.keyId)).toEqual(['k1']);
  expect(db.getAllOperatorKeys()).toEqual([{ keyId: 'k1', pub: 'PUB' }]);

  const del = await request(app)
    .delete('/api/auth/signing-keys/k1')
    .set('Cookie', `sid=${sessionId}`)
    .send({ mfaCode: 'x' });
  expect(del.status).toBe(200);
  expect(db.getUserSigningKeys(userId)).toEqual([]);
});

it('rejects orchestrator role', async () => {
  const app = appAs();
  // Create an orchestrator user and session
  const orchId = db.createUser({ email: 'orch@x.com', passwordHash: 'h', role: 'orchestrator', companyIds: [] }).id;
  const { sessionId } = createSession(orchId);
  const post = await request(app)
    .post('/api/auth/signing-keys')
    .set('Cookie', `sid=${sessionId}`)
    .send({ pub: 'P', keyId: 'k1' });
  expect(post.status).toBe(401);
});

it('rejects missing pub or keyId', async () => {
  const app = appAs();
  const { sessionId } = createSession(userId);
  expect((await request(app)
    .post('/api/auth/signing-keys')
    .set('Cookie', `sid=${sessionId}`)
    .send({ keyId: 'k1' })).status).toBe(400);
  expect((await request(app)
    .post('/api/auth/signing-keys')
    .set('Cookie', `sid=${sessionId}`)
    .send({ pub: 'P' })).status).toBe(400);
});

it('blocks revoking the last operator key when a device has operatorEnforce:true (409)', async () => {
  const app = appAs();
  const { sessionId } = createSession(userId);
  // Enroll exactly one key
  await request(app)
    .post('/api/auth/signing-keys')
    .set('Cookie', `sid=${sessionId}`)
    .send({ pub: 'PUB', keyId: 'k1', label: 'Chrome', mfaCode: code() });
  // Mark a device as enforce-required
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online', operatorEnforce: true });
  // Attempt to revoke — should be blocked
  const del = await request(app)
    .delete('/api/auth/signing-keys/k1')
    .set('Cookie', `sid=${sessionId}`)
    .send({ mfaCode: 'x' });
  expect(del.status).toBe(409);
  expect(del.body.error).toMatch(/last operator key/i);
  // Key must still be present
  expect(db.getAllOperatorKeys().map(k => k.keyId)).toContain('k1');
});

it('allows revoking when another key remains even with an enforced device; and allows when no device enforces', async () => {
  const app = appAs();
  const { sessionId } = createSession(userId);
  // Enroll two keys
  await request(app)
    .post('/api/auth/signing-keys')
    .set('Cookie', `sid=${sessionId}`)
    .send({ pub: 'PUB1', keyId: 'k1', label: 'Chrome', mfaCode: code() });
  await request(app)
    .post('/api/auth/signing-keys')
    .set('Cookie', `sid=${sessionId}`)
    .send({ pub: 'PUB2', keyId: 'k2', label: 'Firefox', mfaCode: code(30) });
  // Mark a device as enforce-required
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online', operatorEnforce: true });
  // Revoking k1 is allowed because k2 remains
  const del1 = await request(app)
    .delete('/api/auth/signing-keys/k1')
    .set('Cookie', `sid=${sessionId}`)
    .send({ mfaCode: 'x' });
  expect(del1.status).toBe(200);
  expect(db.getAllOperatorKeys().map(k => k.keyId)).toEqual(['k2']);
  // Now only k2 remains but device still enforces — remove enforce, then last key revocation is allowed
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online', operatorEnforce: false });
  const del2 = await request(app)
    .delete('/api/auth/signing-keys/k2')
    .set('Cookie', `sid=${sessionId}`)
    .send({ mfaCode: 'x' });
  expect(del2.status).toBe(200);
  expect(db.getAllOperatorKeys()).toEqual([]);
});
