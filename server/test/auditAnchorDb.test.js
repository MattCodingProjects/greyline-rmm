import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db;
beforeEach(() => {
  process.env.DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-anchordb-')), 'greyline.json');
  process.env.DB_KEY = 'test-key-anchordb';
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  db._resetForTests();
});

describe('audit-anchor DB layer', () => {
  it('getAuditHead returns null on an empty chain, then the last entry', () => {
    expect(db.getAuditHead()).toBeNull();
    const e1 = db.appendAuditEvent('t', 'a', {});
    const e2 = db.appendAuditEvent('t', 'a', {});
    expect(db.getAuditHead()).toEqual({ seq: e2.seq, hash: e2.hash });
    expect(e2.seq).toBe(e1.seq + 1);
  });

  it('computeHeadHashAt returns a live entry hash at its seq, null for an absent seq', () => {
    const e1 = db.appendAuditEvent('t', 'a', {});
    const e2 = db.appendAuditEvent('t', 'a', {});
    expect(db.computeHeadHashAt(e1.seq)).toBe(e1.hash);
    expect(db.computeHeadHashAt(e2.seq)).toBe(e2.hash);
    expect(db.computeHeadHashAt(9999)).toBeNull();
  });

  it('recordAuditAnchor caches (dedup by seq, retains ts) and getAuditAnchors filters by since', () => {
    db.recordAuditAnchor({ seq: 5, headHash: 'aa', ts: 't5', psrSig: 's', keyId: 'k', anchoredAt: 1 });
    db.recordAuditAnchor({ seq: 5, headHash: 'aa', ts: 't5', psrSig: 's', keyId: 'k', anchoredAt: 2 }); // dup seq -> no-op
    db.recordAuditAnchor({ seq: 7, headHash: 'bb', ts: 't7', psrSig: 's', keyId: 'k', anchoredAt: 3 });
    expect(db.getAuditAnchors().map(a => a.seq)).toEqual([5, 7]);
    expect(db.getAuditAnchors().find(a => a.seq === 5).ts).toBe('t5'); // ts retained for offline sig re-verify
    expect(db.getAuditAnchors(5).map(a => a.seq)).toEqual([7]);
  });

  it('getCheckpointBoundary is 0 with no checkpoint', () => {
    db.appendAuditEvent('t', 'a', {});
    expect(db.getCheckpointBoundary()).toBe(0);
  });

  it('computeHeadHashAt bridges a checkpoint droppedThrough; boundary reflects it', () => {
    // Drive enough appends to trigger _checkpointAuditChain (cap 5000). Use the
    // internal helper directly to keep the test fast.
    for (let i = 0; i < 6; i++) db.appendAuditEvent('t', 'a', { i });
    const headBefore = db.getAuditHead().seq;
    db._checkpointAuditChain();
    const boundary = db.getCheckpointBoundary();
    expect(boundary).toBeGreaterThan(0);
    // The checkpoint's droppedThrough seq resolves via droppedHash (non-null).
    expect(db.computeHeadHashAt(boundary)).not.toBeNull();
    // The current live head is still resolvable.
    expect(db.computeHeadHashAt(headBefore)).not.toBeNull();
  });
});
