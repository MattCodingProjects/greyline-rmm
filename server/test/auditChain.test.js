import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let db;

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  // Isolate the DB file, or db.js falls back to the real server/greyline.json and
  // any save() clobbers it (see routePolicy.test.js fix, 2026-07-01).
  process.env.DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-audit-chain-')), 'greyline.json');
  process.env.DB_KEY = 'test-key-audit-chain';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  db._resetForTests();
});

describe('audit chain', () => {
  it('appends entries that chain and verify clean', () => {
    db.appendAuditEvent('action_dispatched', 'matt', { actionId: 'a1', type: 'iisreset' });
    db.appendAuditEvent('action_result', 'system', { actionId: 'a1', status: 'success' });
    const chain = db.getAuditChain();
    expect(chain).toHaveLength(2);
    expect(chain[0].seq).toBe(1);
    expect(chain[1].prevHash).toBe(chain[0].hash);
    expect(db.verifyAuditChain()).toEqual({ ok: true, brokenAtSeq: null });
  });

  it('detects a tampered payload', () => {
    db.appendAuditEvent('action_dispatched', 'matt', { actionId: 'a1' });
    db.appendAuditEvent('action_dispatched', 'matt', { actionId: 'a2' });
    const chain = db.getAuditChain();
    chain[0].payload.actionId = 'HACKED'; // tamper in place
    expect(db.verifyAuditChain()).toEqual({ ok: false, brokenAtSeq: 1 });
  });

  it('detects a deleted middle entry', () => {
    db.appendAuditEvent('x', 'm', { n: 1 });
    db.appendAuditEvent('x', 'm', { n: 2 });
    db.appendAuditEvent('x', 'm', { n: 3 });
    const chain = db.getAuditChain();
    chain.splice(1, 1); // delete seq 2
    expect(db.verifyAuditChain().ok).toBe(false);
  });

  it('genesis entry has the fixed genesis prevHash', () => {
    const e = db.appendAuditEvent('x', 'm', {});
    expect(e.prevHash).toBe('GENESIS');
    expect(e.seq).toBe(1);
  });

  it('verifies clean after a checkpoint and keeps appending (C1)', () => {
    for (let i = 0; i < 6; i++) db.appendAuditEvent('x', 'm', { n: i });
    db._checkpointAuditChain();
    expect(db.verifyAuditChain()).toEqual({ ok: true, brokenAtSeq: null });
    expect(db.getAuditChain()[0].type).toBe('checkpoint');
    db.appendAuditEvent('y', 'm', { n: 99 });
    expect(db.verifyAuditChain().ok).toBe(true);
  });

  it('detects tampering of a kept entry after a checkpoint (C1)', () => {
    for (let i = 0; i < 6; i++) db.appendAuditEvent('x', 'm', { n: i });
    db._checkpointAuditChain();
    const chain = db.getAuditChain();
    const kept = chain.find(e => e.type !== 'checkpoint');
    kept.payload.n = 'HACKED';
    expect(db.verifyAuditChain().ok).toBe(false);
  });

  it('detects a forged checkpoint droppedHash (I1)', () => {
    for (let i = 0; i < 6; i++) db.appendAuditEvent('x', 'm', { n: i });
    db._checkpointAuditChain();
    const cp = db.getAuditChain()[0];
    cp.payload.droppedHash = 'forged';
    expect(db.verifyAuditChain().ok).toBe(false);
  });
});
