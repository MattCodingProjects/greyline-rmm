import { it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, actionsRoute, prov, userId;
function appWith(user) {
  const app = express();
  app.use(express.json());
  const io = { to: () => ({ emit: () => {} }), emit: () => {} };
  app.use((req, _res, next) => { req.user = user; req.io = io; next(); });
  app.use('/api/actions', actionsRoute);
  return app;
}
function makeKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return { privateKey, x: publicKey.export({ format: 'jwk' }).x };
}
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-opdisp-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-opdisp';
  process.env.NODE_ENV = 'test';
  delete process.env.GREYLINE_DISPATCH_HALT;
  for (const m of ['../db.js', '../dispatchHalt.js', '../provenance.js', '../routes/actions.js', '../middleware/perClientActionLimiter.js', '../replayGuard.js']) delete require.cache[require.resolve(m)];
  db = require('../db.js');
  prov = require('../provenance.js');
  actionsRoute = require('../routes/actions.js');
  userId = db.createUser({ email: 'op@x.com', passwordHash: 'h', role: 'admin' }).id;
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
});

function opBody({ k, actionId = 'op-act-1', issuedAt = Date.now(), type = 'flush_dns' } = {}) {
  const env = { actionId, clientId: 'dev-1', type, payload: {}, issuedAt, keyId: 'op1' };
  const sig = crypto.sign(null, Buffer.from(prov.canonicalize(env), 'utf8'), k.privateKey).toString('base64');
  return { clientId: 'dev-1', type, payload: {}, actionId, provenance: { signer: 'operator', keyId: 'op1', issuedAt, sig } };
}

it('accepts a valid operator-signed action and adopts its actionId', async () => {
  const k = makeKey();
  db.addUserSigningKey(userId, { keyId: 'op1', pub: k.x, label: 'Chrome' });
  const res = await request(appWith({ id: userId, role: 'admin' })).post('/api/actions').send(opBody({ k }));
  expect(res.status).toBe(200);
  expect(res.body.actionId).toBe('op-act-1');
  expect(db.getActionById('op-act-1')).toBeTruthy();
});

it('rejects an operator action with an unknown key (403)', async () => {
  const k = makeKey(); // never enrolled
  const res = await request(appWith({ id: userId, role: 'admin' })).post('/api/actions').send(opBody({ k }));
  expect(res.status).toBe(403);
  expect(res.body.error).toBe('provenance_invalid');
});

it('rejects an action signed by ANOTHER enrolled user\'s key (scoped to the session user)', async () => {
  // Non-repudiation: the monitor must verify an operator signature ONLY against the
  // SESSION user's own enrolled keys. Here user B enrols keyId 'op1' and signs with
  // it, but the request runs on user A's session (A has no 'op1'). Even though 'op1'
  // is a globally-enrolled operator key, A's session must NOT be able to dispatch it.
  const otherId = db.createUser({ email: 'op2@x.com', passwordHash: 'h', role: 'admin' }).id;
  const kB = makeKey();
  db.addUserSigningKey(otherId, { keyId: 'op1', pub: kB.x });
  const res = await request(appWith({ id: userId, role: 'admin' })).post('/api/actions').send(opBody({ k: kB }));
  expect(res.status).toBe(403);
  expect(res.body.error).toBe('provenance_invalid');
});

it('rejects a stale operator action (403)', async () => {
  const k = makeKey();
  db.addUserSigningKey(userId, { keyId: 'op1', pub: k.x });
  const res = await request(appWith({ id: userId, role: 'admin' }))
    .post('/api/actions').send(opBody({ k, issuedAt: Date.now() - 999_999 }));
  expect(res.status).toBe(403);
  expect(res.body.error).toBe('provenance_stale');
});

it('rejects a replayed operator actionId (409)', async () => {
  const k = makeKey();
  db.addUserSigningKey(userId, { keyId: 'op1', pub: k.x });
  const app = appWith({ id: userId, role: 'admin' });
  await request(app).post('/api/actions').send(opBody({ k, actionId: 'dup' }));
  const res = await request(app).post('/api/actions').send(opBody({ k, actionId: 'dup' }));
  expect(res.status).toBe(409);
  expect(res.body.error).toBe('provenance_replay');
});

it('pre-rejects an UNSIGNED action to an operatorEnforce device (400)', async () => {
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online', operatorEnforce: true });
  const res = await request(appWith({ id: userId, role: 'admin' }))
    .post('/api/actions').send({ clientId: 'dev-1', type: 'flush_dns', payload: {} });
  expect(res.status).toBe(400);
  expect(res.body.error).toMatch(/signed action/i);
});

it('allows a VALID signed action to an operatorEnforce device (200)', async () => {
  const k = makeKey();
  db.addUserSigningKey(userId, { keyId: 'op1', pub: k.x, label: 'Chrome' });
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online', operatorEnforce: true });
  const res = await request(appWith({ id: userId, role: 'admin' }))
    .post('/api/actions').send(opBody({ k }));
  expect(res.status).toBe(200);
  expect(res.body.actionId).toBe('op-act-1');
});
