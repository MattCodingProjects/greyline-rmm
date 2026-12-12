import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let mintOrchestratorToken;
let db;
let hashAgentToken;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-mint-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-mint';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../../scripts/mint-orchestrator-token.js')];
  db = require('../db.js');
  ({ hashAgentToken } = require('../auth.js'));
  ({ mintOrchestratorToken } = require('../../scripts/mint-orchestrator-token.js'));
});

describe('mintOrchestratorToken', () => {
  it('creates a token bound to the company and returns plaintext once', () => {
    const { token, rec } = mintOrchestratorToken({ companyId: 'co-acme', label: 'psr-acme' });
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(rec.companyId).toBe('co-acme');
    expect(rec.label).toBe('psr-acme');
    // The plaintext resolves to the stored hash.
    const found = db.getOrchestratorTokenByHash(hashAgentToken(token));
    expect(found).toBeTruthy();
    expect(found.companyId).toBe('co-acme');
  });

  it('throws when companyId is missing', () => {
    expect(() => mintOrchestratorToken({ label: 'x' })).toThrow();
  });
});
