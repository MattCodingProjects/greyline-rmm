import { it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, buildAgentConfig, validatePatch;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-opcfg-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-opcfg';
  process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../index.js', '../routes/clients.js']) {
    try { delete require.cache[require.resolve(m)]; } catch {}
  }
  db = require('../db.js');
  ({ buildAgentConfig } = require('../index.js'));
  ({ validatePatch } = require('../routes/clients.js'));
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
});

it('buildAgentConfig carries operatorKeys and operatorEnforce', () => {
  const u = db.createUser({ email: 'op@x.com', passwordHash: 'h', role: 'operator' });
  db.addUserSigningKey(u.id, { keyId: 'op1', pub: 'PUB' });
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online', operatorEnforce: true });
  const cfg = buildAgentConfig('dev-1');
  expect(cfg.operatorKeys).toEqual([{ keyId: 'op1', pub: 'PUB' }]);
  expect(cfg.operatorEnforce).toBe(true);
});

it('guard rail: refuses operatorEnforce=true with no enrolled keys', () => {
  expect(validatePatch({ operatorEnforce: true })).toEqual({ error: expect.stringMatching(/no operator signing keys/i) });
});

it('allows operatorEnforce=true once a key exists', () => {
  const u = db.createUser({ email: 'op@x.com', passwordHash: 'h', role: 'operator' });
  db.addUserSigningKey(u.id, { keyId: 'op1', pub: 'PUB' });
  expect(validatePatch({ operatorEnforce: true })).toEqual({ operatorEnforce: true });
});

it('updateClient persists operatorEnforce (the PATCH write path)', () => {
  expect(db.updateClient('dev-1', { operatorEnforce: true })).toMatchObject({ operatorEnforce: true });
  // Re-read from the store to prove it was actually written, not just returned.
  expect(db.getClient('dev-1').operatorEnforce).toBe(true);
  expect(db.updateClient('dev-1', { operatorEnforce: false }).operatorEnforce).toBe(false);
});
