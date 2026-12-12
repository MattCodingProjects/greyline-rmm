import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import request from 'supertest';
const require = createRequire(import.meta.url);

let app, db, psrClient, currentUser;

function fakeIo() {
  return {
    to: () => ({ emit: () => {} }),
    in: () => ({ disconnectSockets: () => {} }),
  };
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-decomm-rt-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-decomm-rt';
  process.env.DECOMMISSION_STOP_WAIT_MS = '60';
  for (const m of ['../db.js', '../psrClient.js', '../routes/actions.js', '../decommission.js', '../routes/clients.js', '../routes/companies.js', '../routes/decommissions.js', '../replayGuard.js', '../provenance.js']) {
    delete require.cache[require.resolve(m)];
  }
  db = require('../db.js');
  psrClient = require('../psrClient.js');
  vi.spyOn(psrClient, 'deregisterTenant').mockResolvedValue({ ok: true, removed: {} });
  currentUser = { id: 'u-admin', email: 'admin@greyline', role: 'admin' };
  const express = require('express');
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = currentUser; req.io = fakeIo(); next(); });
  app.use('/api/clients', require('../routes/clients.js'));
  app.use('/api/companies', require('../routes/companies.js'));
  app.use('/api/decommissions', require('../routes/decommissions.js'));
  app.use('/api/actions', require('../routes/actions.js'));
});

describe('POST /api/clients/:id/decommission', () => {
  beforeEach(() => db.upsertClient({ id: 'c-old', name: 'Old PC', status: 'offline', last_seen: 1 }));

  it('requires admin', async () => {
    currentUser = { id: 'u-op', email: 'op@greyline', role: 'operator', companyIds: [] };
    const res = await request(app).post('/api/clients/c-old/decommission').send({ confirmName: 'Old PC' });
    expect(res.status).toBe(403);
  });

  it('400s a confirmName mismatch (exact match, no trimming)', async () => {
    const res = await request(app).post('/api/clients/c-old/decommission').send({ confirmName: 'old pc' });
    expect(res.status).toBe(400);
    expect(db.getClient('c-old')).toBeTruthy();
  });

  it('decommissions on exact confirmName and returns the result payload', async () => {
    const res = await request(app).post('/api/clients/c-old/decommission').send({ confirmName: 'Old PC' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.results[0].purged).toBe(true);
    expect(db.getClient('c-old')).toBeFalsy();
    expect(db.getTombstoneForClient('c-old')).toBeTruthy();
  });

  it('re-POST on an already-decommissioned device returns 200 alreadyDecommissioned', async () => {
    await request(app).post('/api/clients/c-old/decommission').send({ confirmName: 'Old PC' });
    const res = await request(app).post('/api/clients/c-old/decommission').send({ confirmName: 'Old PC' });
    expect(res.status).toBe(200);
    expect(res.body.alreadyDecommissioned).toBe(true);
  });

  it('404s an unknown, never-decommissioned id', async () => {
    const res = await request(app).post('/api/clients/c-nope/decommission').send({ confirmName: 'x' });
    expect(res.status).toBe(404);
  });
});

describe('POST /api/companies/:id/decommission', () => {
  let co;
  beforeEach(() => {
    co = db.createCompany({ name: 'Old Corp' });
    db.updateCompany(co.id, { psrTenantId: 't-old' });
    db.upsertClient({ id: 'c-1', name: 'PC One', companyId: co.id, status: 'offline', last_seen: 1 });
  });

  it('requires admin', async () => {
    currentUser = { id: 'u-op', email: 'op@greyline', role: 'operator', companyIds: [co.id] };
    const res = await request(app).post(`/api/companies/${co.id}/decommission`).send({ confirmName: 'Old Corp' });
    expect(res.status).toBe(403);
    expect(db.getCompany(co.id)).toBeTruthy();
    expect(db.getClient('c-1')).toBeTruthy();
  });

  it('400s a confirmName mismatch', async () => {
    const res = await request(app).post(`/api/companies/${co.id}/decommission`).send({ confirmName: 'old corp' });
    expect(res.status).toBe(400);
  });

  it('offboards the whole company on exact confirmName', async () => {
    const res = await request(app).post(`/api/companies/${co.id}/decommission`).send({ confirmName: 'Old Corp' });
    expect(res.status).toBe(200);
    expect(res.body.company.psrDeregistered).toBe(true);
    expect(db.getCompany(co.id)).toBeNull();
    expect(db.getClient('c-1')).toBeFalsy();
  });

  it('re-POST after deletion (tombstone present) re-runs idempotently with the tombstone displayName as confirmName', async () => {
    await request(app).post(`/api/companies/${co.id}/decommission`).send({ confirmName: 'Old Corp' });
    const res = await request(app).post(`/api/companies/${co.id}/decommission`).send({ confirmName: 'Old Corp' });
    expect(res.status).toBe(200);
    expect(psrClient.deregisterTenant).toHaveBeenCalledTimes(2);
  });
});

describe('GET/DELETE /api/decommissions', () => {
  it('lists tombstones and lifts a block', async () => {
    db.upsertClient({ id: 'c-old', name: 'Old PC', status: 'offline', last_seen: 1 });
    await request(app).post('/api/clients/c-old/decommission').send({ confirmName: 'Old PC' });
    const list = await request(app).get('/api/decommissions');
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    const del = await request(app).delete(`/api/decommissions/${list.body[0].id}`);
    expect(del.status).toBe(200);
    expect(db.getTombstoneForClient('c-old')).toBeNull();
    const del2 = await request(app).delete(`/api/decommissions/${list.body[0].id}`);
    expect(del2.status).toBe(404);
  });

  it('list requires admin', async () => {
    currentUser = { id: 'u-op', email: 'op@greyline', role: 'operator', companyIds: [] };
    const res = await request(app).get('/api/decommissions');
    expect(res.status).toBe(403);
  });

  it('lift (DELETE) requires admin', async () => {
    db.upsertClient({ id: 'c-old', name: 'Old PC', status: 'offline', last_seen: 1 });
    await request(app).post('/api/clients/c-old/decommission').send({ confirmName: 'Old PC' });
    const tomb = db.getTombstoneForClient('c-old');
    currentUser = { id: 'u-op', email: 'op@greyline', role: 'operator', companyIds: [] };
    const res = await request(app).delete(`/api/decommissions/${tomb.id}`);
    expect(res.status).toBe(403);
    expect(db.getTombstoneForClient('c-old')).toBeTruthy(); // block NOT lifted
  });
});

// FIX 2 (final-review): the decommission stop signature must be VERIFIED
// against the session user's own enrolled keys (staleness + replay too)
// before its actionId is adopted or an operator signer is sealed into the
// audit chain — and a bad signature must NEVER block the ban.
describe('stopProvenance verification', () => {
  let prov, userId;

  function makeKey() {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    return { privateKey, x: publicKey.export({ format: 'jwk' }).x };
  }

  function signedStop(k, { clientId = 'c-live', actionId = 'stop-1', issuedAt = Date.now(), keyId = 'op1' } = {}) {
    const env = { actionId, clientId, type: 'agent_decommission', payload: {}, issuedAt, keyId };
    const sig = crypto.sign(null, Buffer.from(prov.canonicalize(env), 'utf8'), k.privateKey).toString('base64');
    return { actionId, provenance: { signer: 'operator', keyId, issuedAt, sig } };
  }

  beforeEach(() => {
    prov = require('../provenance.js');
    userId = db.createUser({ email: 'admin@greyline', passwordHash: 'h', role: 'admin' }).id;
    currentUser = { id: userId, email: 'admin@greyline', role: 'admin' };
    db.upsertClient({ id: 'c-live', name: 'Live PC', status: 'online', last_seen: Date.now() });
  });

  it('INVALID sig: 200, still purged+tombstoned, warning recorded, audit NOT operator-sealed, actionId not adopted', async () => {
    const k = makeKey(); // never enrolled — signature cannot verify
    const res = await request(app).post('/api/clients/c-live/decommission')
      .send({ confirmName: 'Live PC', stopProvenance: signedStop(k) });
    expect(res.status).toBe(200);
    expect(db.getClient('c-live')).toBeFalsy();
    expect(db.getTombstoneForClient('c-live')).toBeTruthy();
    expect(res.body.warnings.join(' ')).toMatch(/stop signature rejected \(stop signature invalid\)/);
    const dispatched = db.getAuditChain().filter(e => e.type === 'action_dispatched' && e.payload.clientId === 'c-live');
    expect(dispatched).toHaveLength(1); // the UNSIGNED best-effort stop still went out
    expect(dispatched[0].payload.signer).toBeUndefined();
    expect(dispatched[0].payload.sig).toBeUndefined();
    expect(dispatched[0].payload.actionId).not.toBe('stop-1'); // client-chosen id dropped with the bad sig
  });

  it('actionId colliding with an existing action row is rejected as replayed; ban still completes', async () => {
    const k = makeKey();
    db.addUserSigningKey(userId, { keyId: 'op1', pub: k.x, label: 'Chrome' });
    db.insertAction({ id: 'a-dup', clientId: 'c-elsewhere', type: 'disk_usage', payload: {}, dispatchedAt: 1, dispatchedBy: 't', status: 'success' });
    const res = await request(app).post('/api/clients/c-live/decommission')
      .send({ confirmName: 'Live PC', stopProvenance: signedStop(k, { actionId: 'a-dup' }) });
    expect(res.status).toBe(200);
    expect(res.body.warnings.join(' ')).toMatch(/stop signature rejected \(stop signature replayed\)/);
    expect(db.getTombstoneForClient('c-live')).toBeTruthy();
    const dispatched = db.getAuditChain().filter(e => e.type === 'action_dispatched' && e.payload.clientId === 'c-live');
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].payload.signer).toBeUndefined();
    expect(dispatched[0].payload.actionId).not.toBe('a-dup');
  });

  it('stale issuedAt is rejected (dropped-and-warned), ban still completes', async () => {
    const k = makeKey();
    db.addUserSigningKey(userId, { keyId: 'op1', pub: k.x });
    const res = await request(app).post('/api/clients/c-live/decommission')
      .send({ confirmName: 'Live PC', stopProvenance: signedStop(k, { issuedAt: Date.now() - 999_999 }) });
    expect(res.status).toBe(200);
    expect(res.body.warnings.join(' ')).toMatch(/stop signature rejected \(stop signature stale\)/);
    expect(db.getTombstoneForClient('c-live')).toBeTruthy();
  });

  it('VALID operator-signed stop: actionId adopted, audit sealed with verified operator signer', async () => {
    const k = makeKey();
    db.addUserSigningKey(userId, { keyId: 'op1', pub: k.x, label: 'Chrome' });
    const stop = signedStop(k);
    const res = await request(app).post('/api/clients/c-live/decommission')
      .send({ confirmName: 'Live PC', stopProvenance: stop });
    expect(res.status).toBe(200);
    expect(res.body.warnings.join(' ')).not.toMatch(/stop signature rejected/);
    expect(db.getTombstoneForClient('c-live')).toBeTruthy();
    const dispatched = db.getAuditChain().filter(e => e.type === 'action_dispatched' && e.payload.clientId === 'c-live');
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].payload.actionId).toBe('stop-1');
    expect(dispatched[0].payload.signer).toBe('operator');
    expect(dispatched[0].payload.keyId).toBe('op1');
    expect(dispatched[0].payload.sig).toBe(stop.provenance.sig);
  });

  it("a signature signed by ANOTHER user's enrolled key is rejected (session-scoped verify)", async () => {
    const otherId = db.createUser({ email: 'op2@greyline', passwordHash: 'h', role: 'admin' }).id;
    const kB = makeKey();
    db.addUserSigningKey(otherId, { keyId: 'op1', pub: kB.x });
    const res = await request(app).post('/api/clients/c-live/decommission')
      .send({ confirmName: 'Live PC', stopProvenance: signedStop(kB) });
    expect(res.status).toBe(200);
    expect(res.body.warnings.join(' ')).toMatch(/stop signature rejected \(stop signature invalid\)/);
    expect(db.getTombstoneForClient('c-live')).toBeTruthy();
  });

  it('company flow: per-device map — verified entries relayed, invalid ones become per-device warnings', async () => {
    const co = db.createCompany({ name: 'Mix Corp' });
    db.upsertClient({ id: 'c-a', name: 'PC A', companyId: co.id, status: 'online', last_seen: Date.now() });
    db.upsertClient({ id: 'c-b', name: 'PC B', companyId: co.id, status: 'online', last_seen: Date.now() });
    const kGood = makeKey();
    const kBad = makeKey(); // never enrolled
    db.addUserSigningKey(userId, { keyId: 'op1', pub: kGood.x });
    const goodStop = signedStop(kGood, { clientId: 'c-a', actionId: 'stop-a' });
    const badStop = signedStop(kBad, { clientId: 'c-b', actionId: 'stop-b' });
    const res = await request(app).post(`/api/companies/${co.id}/decommission`)
      .send({ confirmName: 'Mix Corp', stopProvenances: { 'c-a': goodStop, 'c-b': badStop } });
    expect(res.status).toBe(200);
    expect(res.body.warnings.join(' ')).toMatch(/PC B: stop signature rejected \(stop signature invalid\)/);
    const dispatched = db.getAuditChain().filter(e => e.type === 'action_dispatched');
    const forA = dispatched.find(e => e.payload.clientId === 'c-a');
    const forB = dispatched.find(e => e.payload.clientId === 'c-b');
    expect(forA.payload.actionId).toBe('stop-a');
    expect(forA.payload.signer).toBe('operator');
    expect(forB.payload.signer).toBeUndefined();
    expect(forB.payload.actionId).not.toBe('stop-b');
  });
});

// Deferred from Task 3: pin that 'agent_decommission' is NOT a dispatchable
// type via the general remote-action route. It's an internal-only action type
// used solely by decommission.js's own best-effort agent-stop step (via a
// direct socket emit + waitForResult, never through POST /api/actions). If it
// were ever added to actions.js's VALID_TYPES, an operator or the chatbot
// could dispatch it directly outside the decommission flow (no tombstone, no
// purge) — this test guards against that regression.
describe('POST /api/actions type validation (deferred from Task 3)', () => {
  it('rejects type: agent_decommission with 400 Invalid type', async () => {
    db.upsertClient({ id: 'c-online', name: 'Online PC', status: 'online', last_seen: Date.now() });
    const res = await request(app).post('/api/actions').send({ clientId: 'c-online', type: 'agent_decommission' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid type/);
  });
});
