import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
beforeEach(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-for-users';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

describe('users collection', () => {
  it('creates and retrieves a user by email', () => {
    db.createUser({ email: 'alice@example.com', passwordHash: 'hash1', role: 'admin' });
    const u = db.getUserByEmail('alice@example.com');
    expect(u.email).toBe('alice@example.com');
    expect(u.role).toBe('admin');
    expect(u.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('returns undefined for unknown email', () => {
    expect(db.getUserByEmail('nobody@example.com')).toBeUndefined();
  });

  it('rejects duplicate email', () => {
    db.createUser({ email: 'a@b.c', passwordHash: 'h', role: 'admin' });
    expect(() => db.createUser({ email: 'a@b.c', passwordHash: 'h2', role: 'admin' }))
      .toThrow(/exists/);
  });
});
