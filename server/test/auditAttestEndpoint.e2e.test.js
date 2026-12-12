import { describe, it, expect, beforeAll, vi } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let app;
let db;
let psrClient;
let provenance;
let adminCookie;
let operatorCookie;
let priv;

const ADMIN_EMAIL = 'audit-attest-admin@x.com';
const OPER_EMAIL = 'audit-attest-oper@x.com';
const PW = 'correct-horse-attest';

// Mirrors the signCp helper in test/auditAnchor.test.js — PSR-signed checkpoint
// attestation over the domain-separated envelope.
function signCp(privKey, keyId, { droppedThrough, droppedHash, ts }) {
  const canon = provenance.canonicalize({ droppedHash, droppedThrough, kind: 'checkpoint', ts });
  const psrSig = crypto.sign(null, Buffer.from(canon, 'utf8'), privKey).toString('base64');
  return { droppedThrough, droppedHash, ts, psrSig, keyId, anchoredAt: 'a' };
}

beforeAll(async () => {
  const kp = crypto.generateKeyPairSync('ed25519');
  priv = kp.privateKey;
  const pubX = kp.publicKey.export({ format: 'jwk' }).x;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-audit-attest-route-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-audit-attest-route';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';
  process.env.PSR_AUDIT_KEYS = JSON.stringify([{ keyId: 'k1', pub: pubX }]);

  for (const m of ['../db.js', '../auth.js', '../psrClient.js', '../provenance.js', '../auditAnchor.js']) {
    try { delete require.cache[require.resolve(m)]; } catch { /* not yet loaded */ }
  }
  db = require('../db.js');
  psrClient = require('../psrClient.js');
  provenance = require('../provenance.js');
  const auth = require('../auth.js');
  const { hashPassword } = auth;
  db.createUser({ email: ADMIN_EMAIL, passwordHash: await hashPassword(PW), role: 'admin' });
  db.createUser({ email: OPER_EMAIL, passwordHash: await hashPassword(PW), role: 'operator', companyIds: [] });

  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));

  const adminLogin = await request(app).post('/api/auth/login').send({ email: ADMIN_EMAIL, password: PW });
  adminCookie = adminLogin.headers['set-cookie'][0];
  const operLogin = await request(app).post('/api/auth/login').send({ email: OPER_EMAIL, password: PW });
  operatorCookie = operLogin.headers['set-cookie'][0];
});

describe('POST /api/audit/attest-checkpoint', () => {
  it('404s when no checkpoint exists', async () => {
    const res = await request(app).post('/api/audit/attest-checkpoint').set('Cookie', adminCookie);
    expect(res.status).toBe(404);
  });

  it('attests the current checkpoint, audits it, and returns the pair', async () => {
    db.appendAuditEvent('t', 'a', {});
    db.appendAuditEvent('t', 'a', {});
    db._checkpointForTests();
    const cp = db.getCheckpointEntry();
    vi.spyOn(psrClient, 'attestCheckpoint').mockImplementation(async (b) => signCp(priv, 'k1', { ...b }));

    const res = await request(app).post('/api/audit/attest-checkpoint').set('Cookie', adminCookie);
    expect(res.status).toBe(200);
    expect(res.body.attested).toBe(true);
    expect(res.body.droppedThrough).toBe(cp.droppedThrough);
    expect(res.body.droppedHash).toBe(cp.droppedHash);
    expect(db.getCheckpointAttestations()).toHaveLength(1);

    const last = db.getAuditChain().at(-1);
    expect(last.type).toBe('checkpoint_attested');
    expect(last.payload).toMatchObject({ droppedThrough: cp.droppedThrough, droppedHash: cp.droppedHash });
  });

  it('502s (and does not audit) when PSR is unreachable', async () => {
    db.appendAuditEvent('t', 'a', {});
    db.appendAuditEvent('t', 'a', {});
    db._checkpointForTests();
    vi.spyOn(psrClient, 'attestCheckpoint').mockRejectedValue(new Error('down'));

    const chainLenBefore = db.getAuditChain().length;
    const res = await request(app).post('/api/audit/attest-checkpoint').set('Cookie', adminCookie);
    expect(res.status).toBe(502);
    const chainAfter = db.getAuditChain();
    expect(chainAfter.length).toBe(chainLenBefore);
    expect(chainAfter.at(-1).type).not.toBe('checkpoint_attested');
  });

  it('rejects a non-admin session', async () => {
    const res = await request(app).post('/api/audit/attest-checkpoint').set('Cookie', operatorCookie);
    expect([401, 403]).toContain(res.status);
  });
});
