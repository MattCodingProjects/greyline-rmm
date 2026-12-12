import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-tokens-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-tokens';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

describe('agent_tokens collection', () => {
  it('creates a token record and looks it up by hash', () => {
    const rec = db.createAgentToken({ clientId: 'c1', tokenHash: 'h1' });
    expect(rec.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rec.clientId).toBe('c1');
    expect(rec.revokedAt).toBeNull();
    const found = db.getAgentTokenByHash('h1');
    expect(found?.id).toBe(rec.id);
  });

  it('ignores revoked tokens on lookup', () => {
    const rec = db.createAgentToken({ clientId: 'c2', tokenHash: 'h2' });
    db.revokeAgentToken(rec.id);
    expect(db.getAgentTokenByHash('h2')).toBeUndefined();
  });

  it('updates lastSeenAt when touchAgentToken is called', () => {
    const rec = db.createAgentToken({ clientId: 'c3', tokenHash: 'h3' });
    expect(rec.lastSeenAt).toBeNull();
    db.touchAgentToken(rec.id);
    const updated = db.getAgentTokenByHash('h3');
    expect(updated.lastSeenAt).toBeGreaterThan(0);
  });

  it('lists tokens for a given clientId', () => {
    db.createAgentToken({ clientId: 'c4', tokenHash: 'h4a' });
    db.createAgentToken({ clientId: 'c4', tokenHash: 'h4b' });
    db.createAgentToken({ clientId: 'cOther', tokenHash: 'hx' });
    const list = db.getAgentTokensForClient('c4');
    expect(list).toHaveLength(2);
  });

  it('does not expose tokenHash in listed records', () => {
    db.createAgentToken({ clientId: 'c5', tokenHash: 'h5' });
    const list = db.getAgentTokensForClient('c5');
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('tokenHash');
    expect(list[0].id).toBeDefined();
  });

  it('returns copies — mutating a listed record does not alter the store', () => {
    db.createAgentToken({ clientId: 'c6', tokenHash: 'h6' });
    const list = db.getAgentTokensForClient('c6');
    list[0].revokedAt = Date.now();
    expect(db.getAgentTokenByHash('h6')).toBeDefined();
    expect(db.getAgentTokensForClient('c6')).toHaveLength(1);
  });
});
