import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const GOOD_KEY = 'load-failure-test-key';

// Mirror db.js's at-rest format: base64( iv[12] | tag[16] | ct ), key = sha256(raw).
function enc(obj, rawKey) {
  const key = crypto.createHash('sha256').update(rawKey).digest();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

function freshDb(dbFile, rawKey = GOOD_KEY, { allowPlaintext = false } = {}) {
  process.env.DB_FILE = dbFile;
  process.env.DB_KEY = rawKey;
  process.env.NODE_ENV = 'test';
  if (allowPlaintext) process.env.GREYLINE_ALLOW_PLAINTEXT_MIGRATION = '1';
  else delete process.env.GREYLINE_ALLOW_PLAINTEXT_MIGRATION;
  delete require.cache[require.resolve('../db.js')];
  return require('../db.js');
}

const validStore = { clients: { c1: { id: 'c1' } }, metrics: {}, alerts: [], nextAlertId: 1, companies: {}, users: [] };

let tmp, dbFile;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-loadfail-'));
  dbFile = path.join(tmp, 'greyline.json');
});

describe('db.hasLoadFailed() — refuse-to-start signal', () => {
  it('false when no file exists (fresh install)', () => {
    expect(freshDb(dbFile).hasLoadFailed()).toBe(false);
  });

  it('false for a valid file loaded with the correct key (and actually loads it)', () => {
    fs.writeFileSync(dbFile, enc(validStore, GOOD_KEY));
    const db = freshDb(dbFile, GOOD_KEY);
    expect(db.hasLoadFailed()).toBe(false);
    expect(db.getClient('c1')?.id).toBe('c1');
  });

  it('TRUE for an existing file that cannot be decrypted with the current key', () => {
    fs.writeFileSync(dbFile, enc(validStore, 'the-OLD-key'));
    expect(freshDb(dbFile, 'a-DIFFERENT-key').hasLoadFailed()).toBe(true);
  });

  it('TRUE for a corrupt non-plaintext blob', () => {
    fs.writeFileSync(dbFile, 'not-base64-not-json-@@@');
    expect(freshDb(dbFile).hasLoadFailed()).toBe(true);
  });

  it('TRUE for encrypted valid-JSON that fails schema validation', () => {
    fs.writeFileSync(dbFile, enc({ not: 'a store' }, GOOD_KEY));
    expect(freshDb(dbFile, GOOD_KEY).hasLoadFailed()).toBe(true);
  });

  it('TRUE for a plaintext JSON store by default (unauthenticated-tamper defense)', () => {
    // A file starting with "{" is unauthenticated: anyone with FS write (but no
    // DB_KEY) could hand-forge it. Default is fail-closed, and the store is NOT
    // loaded (no forged users/tokens reach the running server).
    fs.writeFileSync(dbFile, JSON.stringify(validStore));
    const db = freshDb(dbFile);
    expect(db.hasLoadFailed()).toBe(true);
    expect(db.getClient('c1')).toBeFalsy(); // forged store not loaded
  });

  it('false for a legacy plaintext JSON store ONLY with GREYLINE_ALLOW_PLAINTEXT_MIGRATION=1', () => {
    fs.writeFileSync(dbFile, JSON.stringify(validStore));
    const db = freshDb(dbFile, GOOD_KEY, { allowPlaintext: true });
    expect(db.hasLoadFailed()).toBe(false);
    expect(db.getClient('c1')?.id).toBe('c1');
  });

  it('false for an empty file (no data to lose)', () => {
    fs.writeFileSync(dbFile, '');
    expect(freshDb(dbFile).hasLoadFailed()).toBe(false);
  });
});
