import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, actionsRoute, prov;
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-prov-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-prov';
  process.env.NODE_ENV = 'test';
  delete process.env.GREYLINE_DISPATCH_HALT;
  const k = makeKey();
  globalThis.__k = k;
  process.env.PSR_PROVENANCE_KEYS = JSON.stringify([{ keyId: 'k1', pub: k.x }]);
  for (const m of ['../db.js', '../dispatchHalt.js', '../provenance.js', '../routes/actions.js', '../middleware/perClientActionLimiter.js']) delete require.cache[require.resolve(m)];
  db = require('../db.js');
  prov = require('../provenance.js');
  actionsRoute = require('../routes/actions.js');
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
});

function psrBody() {
  const k = globalThis.__k;
  const issuedAt = Date.now(); // must be within the Wave C staleness window
  const env = { actionId: 'psr-act-1', clientId: 'dev-1', type: 'iisreset', payload: {}, issuedAt, keyId: 'k1' };
  const sig = crypto.sign(null, Buffer.from(prov.canonicalize(env), 'utf8'), k.privateKey).toString('base64');
  return { clientId: 'dev-1', type: 'iisreset', payload: {}, actionId: 'psr-act-1',
    provenance: { signer: 'psr', keyId: 'k1', issuedAt, sig } };
}

describe('POST /api/actions provenance', () => {
  it('accepts a validly-signed PSR action and records signer+sig in audit', async () => {
    const res = await request(appWith({ role: 'orchestrator', email: 'psr', companyId: 'co-1' })).post('/api/actions').send(psrBody());
    expect(res.status).toBe(200);
    const chain = db.getAuditChain();
    const ev = chain.find(e => e.type === 'action_dispatched' && e.payload.actionId === 'psr-act-1');
    expect(ev.payload).toMatchObject({ signer: 'psr', keyId: 'k1' });
    expect(ev.payload.sig).toBeTruthy();
    // monitor used PSR's actionId verbatim
    expect(db.getActionById('psr-act-1')).toBeTruthy();
  });

  it('rejects a PSR action with a bad signature (403) and audits the failure', async () => {
    const body = psrBody();
    body.payload = { tampered: true }; // sig no longer matches
    const res = await request(appWith({ role: 'orchestrator', email: 'psr', companyId: 'co-1' })).post('/api/actions').send(body);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'provenance_invalid' });
    expect(db.getAuditChain().some(e => e.type === 'action_provenance_invalid')).toBe(true);
  });

  it('records signer attribution for an operator action (no crypto sig)', async () => {
    const res = await request(appWith({ role: 'admin', email: 'matt@x.co' }))
      .post('/api/actions').send({ clientId: 'dev-1', type: 'iisreset', payload: {} });
    expect(res.status).toBe(200);
    const ev = db.getAuditChain().find(e => e.type === 'action_dispatched');
    expect(ev.payload.signer).toBe('matt@x.co');
  });
});
