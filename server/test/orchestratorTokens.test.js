import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { hashAgentToken } = require('../auth.js');

let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-orch-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-orch';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

describe('orchestratorTokens collection', () => {
  it('creates a token storing only the hash and resolves it by hash', () => {
    const rec = db.createOrchestratorToken({ companyId: 'co-1', tokenHash: hashAgentToken('secret-A'), label: 'acme' });
    expect(rec.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rec.companyId).toBe('co-1');
    expect(rec.revokedAt).toBeNull();
    const found = db.getOrchestratorTokenByHash(hashAgentToken('secret-A'));
    expect(found?.companyId).toBe('co-1');
    expect(db.getOrchestratorTokenByHash(hashAgentToken('wrong'))).toBeFalsy();
  });

  it('revoked tokens no longer resolve', () => {
    const rec = db.createOrchestratorToken({ companyId: 'co-1', tokenHash: hashAgentToken('secret-B') });
    expect(db.revokeOrchestratorToken(rec.id)).toBe(true);
    expect(db.getOrchestratorTokenByHash(hashAgentToken('secret-B'))).toBeFalsy();
  });

  it('listOrchestratorTokens omits the hash', () => {
    db.createOrchestratorToken({ companyId: 'co-1', tokenHash: hashAgentToken('secret-C'), label: 'x' });
    const list = db.listOrchestratorTokens();
    expect(list).toHaveLength(1);
    expect(list[0].tokenHash).toBeUndefined();
    expect(list[0].companyId).toBe('co-1');
  });

  it('does not throw when loading a pre-Phase-2 store lacking orchestratorTokens', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-legacy-'));
    const dbFile = path.join(tmp, 'greyline.json');
    // Pre-Phase-2 persisted shape (load() accepts legacy plaintext JSON). No orchestratorTokens key.
    fs.writeFileSync(dbFile, JSON.stringify({
      clients: {}, metrics: {}, alerts: [], companies: {}, users: [],
      agentTokens: [], actions: [], installedApps: {}, nextAlertId: 1,
    }));
    process.env.DB_FILE = dbFile;
    process.env.DB_KEY = 'test-db-key-legacy';
    delete require.cache[require.resolve('../db.js')];
    const db2 = require('../db.js');
    expect(() => db2.getOrchestratorTokenByHash('whatever')).not.toThrow();
    expect(db2.getOrchestratorTokenByHash('whatever')).toBeFalsy();
  });
});
