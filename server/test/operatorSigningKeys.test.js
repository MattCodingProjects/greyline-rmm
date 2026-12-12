import { it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-opkeys-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-opkeys';
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

it('adds, lists, flattens, and removes operator signing keys', () => {
  const u = db.createUser({ email: 'op@x.com', passwordHash: 'h', role: 'operator' });
  expect(db.addUserSigningKey(u.id, { keyId: 'k1', pub: 'PUBONE', label: 'Chrome' })).toBe(true);
  // idempotent on keyId
  expect(db.addUserSigningKey(u.id, { keyId: 'k1', pub: 'PUBONE', label: 'Chrome' })).toBe(true);
  db.addUserSigningKey(u.id, { keyId: 'k2', pub: 'PUBTWO', label: 'Safari' });

  const listed = db.getUserSigningKeys(u.id);
  expect(listed.map(k => k.keyId).sort()).toEqual(['k1', 'k2']);
  expect(listed[0]).toHaveProperty('enrolledAt');

  const all = db.getAllOperatorKeys();
  expect(all).toEqual(expect.arrayContaining([
    { keyId: 'k1', pub: 'PUBONE' }, { keyId: 'k2', pub: 'PUBTWO' },
  ]));

  expect(db.removeUserSigningKey(u.id, 'k1')).toBe(true);
  expect(db.getUserSigningKeys(u.id).map(k => k.keyId)).toEqual(['k2']);
});

it('returns false adding a key for a missing user', () => {
  expect(db.addUserSigningKey('nope', { keyId: 'k1', pub: 'P' })).toBe(false);
});
