import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
let hashAgentToken;
let requireAuth;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-audit-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-audit';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../middleware/requireAuth.js')];
  db = require('../db.js');
  ({ hashAgentToken } = require('../auth.js'));
  requireAuth = require('../middleware/requireAuth.js');
});

describe('orchestrator auth attaches tokenId', () => {
  it('resolves a bearer token to a user carrying companyId AND tokenId', () => {
    const rec = db.createOrchestratorToken({ companyId: 'co-acme', tokenHash: hashAgentToken('tok-x'), label: 'acme' });
    const req = {
      headers: { authorization: 'Bearer tok-x' },
      originalUrl: '/api/actions/',
      cookies: {},
    };
    let nextCalled = false;
    requireAuth(req, { status: () => ({ json: () => {} }) }, () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
    expect(req.user.companyId).toBe('co-acme');
    expect(req.user.tokenId).toBe(rec.id);
  });
});
