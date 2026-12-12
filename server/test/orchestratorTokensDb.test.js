import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let db;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-otdb-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-otdb';
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

describe('getOrchestratorTokensForCompany', () => {
  it('returns only active tokens for the company, without tokenHash', () => {
    db.createOrchestratorToken({ companyId: 'co-a', tokenHash: 'h1', label: 'one' });
    const rec2 = db.createOrchestratorToken({ companyId: 'co-a', tokenHash: 'h2' });
    db.createOrchestratorToken({ companyId: 'co-b', tokenHash: 'h3' });
    db.revokeOrchestratorToken(rec2.id);

    const active = db.getOrchestratorTokensForCompany('co-a');
    expect(active).toHaveLength(1);
    expect(active[0].companyId).toBe('co-a');
    expect(active[0].label).toBe('one');
    expect(active[0].tokenHash).toBeUndefined();
  });

  it('returns [] for a company with no tokens', () => {
    expect(db.getOrchestratorTokensForCompany('nope')).toEqual([]);
  });
});
