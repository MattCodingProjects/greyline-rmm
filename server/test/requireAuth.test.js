import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function mkRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

let requireAuth, db, createSession;
let userId;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-for-reqauth';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  delete require.cache[require.resolve('../middleware/requireAuth.js')];
  db = require('../db.js');
  ({ createSession } = require('../auth.js'));
  requireAuth = require('../middleware/requireAuth.js');
  const u = db.createUser({ email: `u${Date.now()}@x.com`, passwordHash: 'x', role: 'admin' });
  userId = u.id;
});

describe('requireAuth', () => {
  it('rejects missing cookie', () => {
    const res = mkRes();
    let nextCalled = false;
    requireAuth({ cookies: {} }, res, () => { nextCalled = true; });
    expect(res.statusCode).toBe(401);
    expect(nextCalled).toBe(false);
  });

  it('rejects invalid session id', () => {
    const res = mkRes();
    requireAuth({ cookies: { sid: 'nope' } }, res, () => {});
    expect(res.statusCode).toBe(401);
  });

  it('accepts valid session and attaches req.user', () => {
    const { sessionId } = createSession(userId);
    const req = { cookies: { sid: sessionId } };
    const res = mkRes();
    let nextCalled = false;
    requireAuth(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
    expect(req.user.id).toBe(userId);
  });
});
