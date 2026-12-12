import { it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, actionsRoute, prov, buildAgentConfig;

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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-chatbot-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-chatbot';
  process.env.NODE_ENV = 'test';
  delete process.env.GREYLINE_DISPATCH_HALT;
  delete process.env.CHATBOT_PROVENANCE_KEYS;
  for (const m of ['../db.js', '../dispatchHalt.js', '../provenance.js', '../routes/actions.js', '../index.js', '../middleware/perClientActionLimiter.js', '../replayGuard.js']) {
    try { delete require.cache[require.resolve(m)]; } catch {}
  }
  db = require('../db.js');
  prov = require('../provenance.js');
  actionsRoute = require('../routes/actions.js');
  ({ buildAgentConfig } = require('../index.js'));
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
});

function chatbotBody({ k, actionId = 'cb-act-1', issuedAt = Date.now(), type = 'flush_dns', keyId = 'cb1' } = {}) {
  const env = { actionId, clientId: 'dev-1', type, payload: {}, issuedAt, keyId };
  const sig = crypto.sign(null, Buffer.from(prov.canonicalize(env), 'utf8'), k.privateKey).toString('base64');
  return { clientId: 'dev-1', type, payload: {}, actionId, provenance: { signer: 'chatbot', keyId, issuedAt, sig } };
}

it('accepts a valid chatbot-signed action, adopts its actionId, and audits signer:chatbot', async () => {
  const k = makeKey();
  process.env.CHATBOT_PROVENANCE_KEYS = JSON.stringify([{ keyId: 'cb1', pub: k.x }]);
  const res = await request(appWith({ id: 'u1', role: 'admin' })).post('/api/actions').send(chatbotBody({ k }));
  expect(res.status).toBe(200);
  expect(res.body.actionId).toBe('cb-act-1');
  expect(db.getActionById('cb-act-1')).toBeTruthy();
  const ev = db.getAuditChain().find(e => e.type === 'action_dispatched');
  expect(ev.payload.signer).toBe('chatbot');
  expect(ev.payload.keyId).toBe('cb1');
});

it('rejects a chatbot action signed with an unknown key (403)', async () => {
  const k = makeKey(); // its pub is NOT the configured one
  process.env.CHATBOT_PROVENANCE_KEYS = JSON.stringify([{ keyId: 'cb1', pub: makeKey().x }]);
  const res = await request(appWith({ id: 'u1', role: 'admin' })).post('/api/actions').send(chatbotBody({ k }));
  expect(res.status).toBe(403);
  expect(res.body.error).toBe('provenance_invalid');
});

it('rejects a chatbot action when no chatbot keys are configured (403)', async () => {
  const k = makeKey();
  const res = await request(appWith({ id: 'u1', role: 'admin' })).post('/api/actions').send(chatbotBody({ k }));
  expect(res.status).toBe(403);
});

it('rejects a replayed chatbot actionId (409)', async () => {
  const k = makeKey();
  process.env.CHATBOT_PROVENANCE_KEYS = JSON.stringify([{ keyId: 'cb1', pub: k.x }]);
  const app = appWith({ id: 'u1', role: 'admin' });
  expect((await request(app).post('/api/actions').send(chatbotBody({ k }))).status).toBe(200);
  const res = await request(app).post('/api/actions').send(chatbotBody({ k })); // same actionId
  expect(res.status).toBe(409);
  expect(res.body.error).toBe('provenance_replay');
});

it('rejects a stale chatbot action (403 provenance_stale)', async () => {
  const k = makeKey();
  process.env.CHATBOT_PROVENANCE_KEYS = JSON.stringify([{ keyId: 'cb1', pub: k.x }]);
  const res = await request(appWith({ id: 'u1', role: 'admin' }))
    .post('/api/actions').send(chatbotBody({ k, issuedAt: Date.now() - 20 * 60_000 }));
  expect(res.status).toBe(403);
  expect(res.body.error).toBe('provenance_stale');
});

it('buildAgentConfig carries chatbotKeys from env', () => {
  process.env.CHATBOT_PROVENANCE_KEYS = JSON.stringify([{ keyId: 'cb1', pub: 'PUB' }]);
  const cfg = buildAgentConfig('dev-1');
  expect(cfg.chatbotKeys).toEqual([{ keyId: 'cb1', pub: 'PUB' }]);
});
