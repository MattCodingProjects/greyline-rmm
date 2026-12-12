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
let cookie;
let priv;

beforeAll(async () => {
  const kp = crypto.generateKeyPairSync('ed25519');
  priv = kp.privateKey;
  const pubX = kp.publicKey.export({ format: 'jwk' }).x;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-audit-verify-route-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-audit-verify-route';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';
  process.env.PSR_AUDIT_KEYS = JSON.stringify([{ keyId: 'k1', pub: pubX }]);

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  delete require.cache[require.resolve('../psrClient.js')];
  delete require.cache[require.resolve('../provenance.js')];
  db = require('../db.js');
  psrClient = require('../psrClient.js');
  provenance = require('../provenance.js');
  const auth = require('../auth.js');
  const { hashPassword } = auth;
  db.createUser({ email: 'audit-verify@x.com', passwordHash: await hashPassword('correct-horse-audit'), role: 'admin' });

  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));

  const login = await request(app).post('/api/auth/login').send({ email: 'audit-verify@x.com', password: 'correct-horse-audit' });
  cookie = login.headers['set-cookie'][0];
});

describe('GET /api/audit/verify — internal + anchored', () => {
  it('returns both internal and anchored sections when there are no anchors', async () => {
    db.appendAuditEvent('t', 'a', {});
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([]);
    const r = await request(app).get('/api/audit/verify').set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.internal).toMatchObject({ ok: true });
    expect(r.body.anchored).toMatchObject({ ok: true });
    expect(r.body.anchored).toHaveProperty('source');
  });

  it('reports anchored tamper when the live chain diverges from a PSR anchor', async () => {
    const e = db.appendAuditEvent('t', 'a', {});
    const ts = 't';
    const canon = provenance.canonicalize({ seq: e.seq, headHash: 'ff'.padEnd(64, '0'), ts });
    const psrSig = crypto.sign(null, Buffer.from(canon, 'utf8'), priv).toString('base64');
    const anchor = { seq: e.seq, headHash: 'ff'.padEnd(64, '0'), ts, psrSig, keyId: 'k1', anchoredAt: 1 };
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([anchor]);
    const r = await request(app).get('/api/audit/verify').set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.anchored.ok).toBe(false);
    expect(r.body.anchored.tamperAtSeq).toBe(e.seq);
  });
});
