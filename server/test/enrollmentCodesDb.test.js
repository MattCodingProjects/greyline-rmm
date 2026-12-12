import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db;
let dbFile;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-ec-db-'));
  dbFile = path.join(tmp, 'greyline.json');
  process.env.DB_FILE = dbFile;
  process.env.DB_KEY = 'test-db-key-ec';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

function mk(extra = {}) {
  return db.createEnrollmentCode({
    codeHash: 'h' + Math.random(), companyId: 'co-1', companyName: 'Acme',
    label: 'rollout', maxUses: 2, expiresAt: Date.now() + 3600_000, createdBy: 'u-1', ...extra,
  });
}

describe('enrollment code DB', () => {
  it('creates with usedCount 0 / revoked false and looks up by hash', () => {
    const rec = mk({ codeHash: 'hash-A' });
    expect(rec.usedCount).toBe(0);
    expect(rec.revoked).toBe(false);
    expect(db.getEnrollmentCodeByHash('hash-A').id).toBe(rec.id);
  });
  it('consumes uses atomically and revokes', () => {
    const rec = mk({ codeHash: 'hash-B' });
    expect(db.consumeEnrollmentCodeUse(rec.id)).toBe(true);
    expect(db.getEnrollmentCodeByHash('hash-B').usedCount).toBe(1);
    expect(db.getEnrollmentCodeByHash('hash-B').lastUsedAt).toBeTypeOf('number');
    expect(db.revokeEnrollmentCode(rec.id)).toBe(true);
    expect(db.getEnrollmentCodeByHash('hash-B').revoked).toBe(true);
  });
  it('lists newest first and strips codeHash', () => {
    const a = mk({ codeHash: 'h1' }); const b = mk({ codeHash: 'h2' });
    const list = db.listEnrollmentCodes();
    expect(list.map(r => r.id).slice(0, 2)).toEqual([b.id, a.id]);
    expect(list[0]).not.toHaveProperty('codeHash');
    expect(list[1]).not.toHaveProperty('codeHash');
  });

  it('consumeEnrollmentCodeUse returns false for nonexistent id', () => {
    expect(db.consumeEnrollmentCodeUse('nonexistent')).toBe(false);
  });

  it('revokeEnrollmentCode returns false for nonexistent id', () => {
    expect(db.revokeEnrollmentCode('nonexistent')).toBe(false);
  });
});

describe('backward-compat load — no enrollmentCodes key in persisted store', () => {
  it('listEnrollmentCodes returns [] when loaded DB has no enrollmentCodes key', () => {
    // Simulate a pre-feature greyline.json that was saved without enrollmentCodes
    const legacyStore = {
      clients: {}, metrics: {}, alerts: [], companies: {}, users: [],
      agentTokens: [], orchestratorTokens: [], actions: [], installedApps: {},
      dispatchHalt: { fleet: { halted: false, by: null, at: null, reason: null }, companies: {}, clients: {} },
      auditChain: [], nextAlertId: 1,
      // intentionally omits enrollmentCodes
    };
    const key = crypto.createHash('sha256').update(process.env.DB_KEY).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(JSON.stringify(legacyStore), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    fs.writeFileSync(dbFile, Buffer.concat([iv, tag, enc]).toString('base64'));

    delete require.cache[require.resolve('../db.js')];
    const db2 = require('../db.js');
    expect(() => db2.listEnrollmentCodes()).not.toThrow();
    expect(db2.listEnrollmentCodes()).toEqual([]);
  });
});
