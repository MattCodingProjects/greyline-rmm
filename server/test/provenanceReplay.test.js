import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// SP-4 Wave C: the monitor must reject stale or replayed PSR-signed actions.
// issuedAt is part of the signed envelope, so an attacker cannot forge a fresh
// timestamp without the PSR private key — the staleness window is therefore a
// meaningful replay bound, and actionId dedupe blocks re-dispatch of a captured
// (still-fresh) body.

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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-prov-replay-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-prov-replay';
  process.env.NODE_ENV = 'test';
  delete process.env.GREYLINE_DISPATCH_HALT;
  delete process.env.PROVENANCE_MAX_AGE_MS;
  delete process.env.PROVENANCE_FUTURE_SKEW_MS;
  const k = makeKey();
  globalThis.__k = k;
  process.env.PSR_PROVENANCE_KEYS = JSON.stringify([{ keyId: 'k1', pub: k.x }]);
  for (const m of ['../db.js', '../dispatchHalt.js', '../provenance.js', '../routes/actions.js', '../middleware/perClientActionLimiter.js', '../replayGuard.js']) delete require.cache[require.resolve(m)];
  db = require('../db.js');
  prov = require('../provenance.js');
  actionsRoute = require('../routes/actions.js');
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
});

// Build a signed PSR body with a caller-chosen actionId + issuedAt.
function psrBody({ actionId = 'psr-act-1', issuedAt = Date.now() } = {}) {
  const k = globalThis.__k;
  const env = { actionId, clientId: 'dev-1', type: 'iisreset', payload: {}, issuedAt, keyId: 'k1' };
  const sig = crypto.sign(null, Buffer.from(prov.canonicalize(env), 'utf8'), k.privateKey).toString('base64');
  return { clientId: 'dev-1', type: 'iisreset', payload: {}, actionId,
    provenance: { signer: 'psr', keyId: 'k1', issuedAt, sig } };
}
const psr = () => appWith({ role: 'orchestrator', email: 'psr', companyId: 'co-1' });

describe('POST /api/actions provenance replay/staleness (Wave C)', () => {
  it('accepts a fresh, unique signed action', async () => {
    const res = await request(psr()).post('/api/actions').send(psrBody());
    expect(res.status).toBe(200);
  });

  it('rejects a signed action whose issuedAt is older than the staleness window', async () => {
    const issuedAt = Date.now() - (11 * 60 * 1000); // 11 min old, window is 10 min
    const res = await request(psr()).post('/api/actions').send(psrBody({ issuedAt }));
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'provenance_stale' });
    expect(db.getAuditChain().some(e => e.type === 'action_provenance_stale')).toBe(true);
    expect(db.getActionById('psr-act-1')).toBeNull();
  });

  it('rejects a signed action issued too far in the future (beyond clock skew)', async () => {
    const issuedAt = Date.now() + (5 * 60 * 1000); // 5 min in the future
    const res = await request(psr()).post('/api/actions').send(psrBody({ issuedAt }));
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'provenance_stale' });
  });

  it('rejects a signed action with a missing/non-numeric issuedAt', async () => {
    const body = psrBody();
    body.provenance.issuedAt = undefined; // breaks the signature too, but staleness must also catch it
    const res = await request(psr()).post('/api/actions').send(body);
    expect(res.status).not.toBe(200);
  });

  it('rejects a replay of an already-dispatched actionId (409)', async () => {
    const body = psrBody({ actionId: 'psr-replay-1' });
    const first = await request(psr()).post('/api/actions').send(body);
    expect(first.status).toBe(200);
    // Resend the exact same signed body — actionId already used.
    const second = await request(psr()).post('/api/actions').send(body);
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ error: 'provenance_replay' });
    expect(db.getAuditChain().some(e => e.type === 'action_provenance_replay')).toBe(true);
  });

  it('rejects a replay even after the actionId is evicted from action history', async () => {
    // The replay defense must not depend on the 5000-action history cap: under
    // high dispatch volume a signed actionId can be evicted from db.getActionById
    // while still inside its staleness window. An independent nonce cache must
    // still catch the replay. Simulate eviction by deleting the row.
    const body = psrBody({ actionId: 'psr-evicted-1' });
    const first = await request(psr()).post('/api/actions').send(body);
    expect(first.status).toBe(200);
    db.deleteActions(['psr-evicted-1']); // evict from history
    expect(db.getActionById('psr-evicted-1')).toBeNull();
    const second = await request(psr()).post('/api/actions').send(body);
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ error: 'provenance_replay' });
  });

  it('honours a configurable staleness window via PROVENANCE_MAX_AGE_MS', async () => {
    process.env.PROVENANCE_MAX_AGE_MS = '1000'; // 1s window
    for (const m of ['../routes/actions.js']) delete require.cache[require.resolve(m)];
    actionsRoute = require('../routes/actions.js');
    const issuedAt = Date.now() - 5000; // 5s old
    const res = await request(psr()).post('/api/actions').send(psrBody({ issuedAt }));
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'provenance_stale' });
  });
});
