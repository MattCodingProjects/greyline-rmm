import { it, expect, beforeEach, describe } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Regression for pentest finding B1: POST /api/auth/signing-keys enrolls any
// attacker-supplied public key under a bare session cookie (mfa:'exempt') with no
// proof-of-possession / step-up. An attacker with a stolen operator cookie enrolls
// their OWN key, then signs actions that pass verification even on operatorEnforce
// devices — defeating Wave C. Fix: require a fresh MFA (TOTP) step-up at enrollment.
let db, authRoute, totp, userId, createSession, secret;
function appAs() {
  const app = express();
  app.use(express.json());
  app.use(require('cookie-parser')());
  app.use('/api/auth', authRoute);
  return app;
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-stepup-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-stepup';
  process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../routes/auth.js', '../middleware/requireAuth.js', '../auth.js', '../totp.js']) delete require.cache[require.resolve(m)];
  db = require('../db.js');
  totp = require('../totp.js');
  createSession = require('../auth.js').createSession;
  authRoute = require('../routes/auth.js');
  // Operators are force-MFA'd in prod; model an MFA-enrolled operator.
  secret = totp.generateSecret();
  userId = db.createUser({ email: 'op@x.com', passwordHash: 'h', role: 'operator' }).id;
  db.updateUserMfa(userId, { mfaEnabled: true, mfaSecret: secret });
});

describe('POST /api/auth/signing-keys — MFA step-up (anti stolen-cookie enrollment)', () => {
  it('rejects enrollment with NO mfa code (401)', async () => {
    const { sessionId } = createSession(userId);
    const res = await request(appAs())
      .post('/api/auth/signing-keys')
      .set('Cookie', `sid=${sessionId}`)
      .send({ pub: 'ATTACKER_PUB', keyId: 'atk-1' });
    expect(res.status).toBe(401);
    expect(db.getUserSigningKeys(userId)).toEqual([]);
  });

  it('rejects enrollment with a WRONG mfa code (401)', async () => {
    const { sessionId } = createSession(userId);
    const res = await request(appAs())
      .post('/api/auth/signing-keys')
      .set('Cookie', `sid=${sessionId}`)
      .send({ pub: 'ATTACKER_PUB', keyId: 'atk-1', mfaCode: '000000' });
    expect(res.status).toBe(401);
    expect(db.getUserSigningKeys(userId)).toEqual([]);
  });

  it('accepts enrollment with a valid fresh TOTP code (201)', async () => {
    const { sessionId } = createSession(userId);
    const code = totp.totp(secret);
    const res = await request(appAs())
      .post('/api/auth/signing-keys')
      .set('Cookie', `sid=${sessionId}`)
      .send({ pub: 'REAL_PUB', keyId: 'k1', label: 'Chrome', mfaCode: code });
    expect(res.status).toBe(201);
    expect(db.getUserSigningKeys(userId).map(k => k.keyId)).toEqual(['k1']);
  });

  it('rejects a REPLAYED code — the step-up is single-use', async () => {
    const { sessionId } = createSession(userId);
    const code = totp.totp(secret);
    const app = appAs();
    const first = await request(app).post('/api/auth/signing-keys')
      .set('Cookie', `sid=${sessionId}`).send({ pub: 'P1', keyId: 'k1', mfaCode: code });
    expect(first.status).toBe(201);
    // Same code again (still inside its validity window) must be refused.
    const replay = await request(app).post('/api/auth/signing-keys')
      .set('Cookie', `sid=${sessionId}`).send({ pub: 'P2', keyId: 'k2', mfaCode: code });
    expect(replay.status).toBe(401);
    expect(db.getUserSigningKeys(userId).map(k => k.keyId)).toEqual(['k1']);
  });
});

describe('DELETE /api/auth/signing-keys/:keyId — MFA step-up (symmetric with enrollment)', () => {
  // A stolen session cookie must not be able to mutate the operator's signing posture
  // by revoking keys either. Revocation now requires the same single-use step-up.
  function enroll(app, sessionId, keyId, off = 0) {
    return request(app).post('/api/auth/signing-keys')
      .set('Cookie', `sid=${sessionId}`)
      .send({ pub: `PUB-${keyId}`, keyId, mfaCode: totp.totp(secret, Date.now() / 1000 + off) });
  }

  it('rejects revocation with NO mfa code (401) and keeps the key', async () => {
    const { sessionId } = createSession(userId);
    const app = appAs();
    await enroll(app, sessionId, 'k1');
    const res = await request(app).delete('/api/auth/signing-keys/k1').set('Cookie', `sid=${sessionId}`);
    expect(res.status).toBe(401);
    expect(db.getUserSigningKeys(userId).map(k => k.keyId)).toEqual(['k1']);
  });

  it('rejects revocation with a WRONG mfa code (401) and keeps the key', async () => {
    const { sessionId } = createSession(userId);
    const app = appAs();
    await enroll(app, sessionId, 'k1');
    const res = await request(app).delete('/api/auth/signing-keys/k1')
      .set('Cookie', `sid=${sessionId}`).send({ mfaCode: '000000' });
    expect(res.status).toBe(401);
    expect(db.getUserSigningKeys(userId).map(k => k.keyId)).toEqual(['k1']);
  });

  it('revokes with a valid fresh TOTP code (200)', async () => {
    const { sessionId } = createSession(userId);
    const app = appAs();
    await enroll(app, sessionId, 'k1');
    // A distinct adjacent-window code (the enroll consumed the current one).
    const res = await request(app).delete('/api/auth/signing-keys/k1')
      .set('Cookie', `sid=${sessionId}`).send({ mfaCode: totp.totp(secret, Date.now() / 1000 + 30) });
    expect(res.status).toBe(200);
    expect(db.getUserSigningKeys(userId)).toEqual([]);
  });
});
