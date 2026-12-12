import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let db;
let dbFile;

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  // Isolate the DB file, or db.js falls back to the real server/greyline.json and
  // any save() clobbers it (see routePolicy.test.js fix, 2026-07-01).
  dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-audit-sanitize-')), 'greyline.json');
  process.env.DB_FILE = dbFile;
  process.env.DB_KEY = 'test-key-audit-sanitize';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  db._resetForTests();
});

// Reload db.js fresh from the on-disk (persisted) file, simulating a server
// restart. This is the step that exposes the undefined-key bug: _canonical()
// hashes `undefined` as `null`, but JSON.stringify (used by save()) drops
// undefined-valued keys entirely, so a payload containing them hashes
// differently before vs. after a restart.
function reloadFromDisk() {
  delete require.cache[require.resolve('../db.js')];
  process.env.DB_FILE = dbFile;
  process.env.DB_KEY = 'test-key-audit-sanitize';
  db = require('../db.js');
}

describe('audit payload sanitization (undefined-key hash corruption)', () => {
  it('reproduces the prod bug: undefined-valued keys must not break the chain across a restart', () => {
    db.appendAuditEvent('action_dispatched', 'op', {
      clientId: 'c1',
      companyId: undefined,
      tokenId: undefined,
    });
    reloadFromDisk();
    expect(db.verifyAuditChain()).toEqual({ ok: true, brokenAtSeq: null });
  });

  it('survives a restart when the undefined value is nested', () => {
    db.appendAuditEvent('action_dispatched', 'op', {
      clientId: 'c1',
      a: { b: undefined },
    });
    reloadFromDisk();
    expect(db.verifyAuditChain()).toEqual({ ok: true, brokenAtSeq: null });
  });

  it('leaves a normal (no-undefined) payload unchanged', () => {
    db.appendAuditEvent('action_dispatched', 'op', { clientId: 'c1', note: 'x' });
    reloadFromDisk();
    const chain = db.getAuditChain();
    expect(chain).toHaveLength(1);
    expect(chain[0].payload).toEqual({ clientId: 'c1', note: 'x' });
    expect(db.verifyAuditChain()).toEqual({ ok: true, brokenAtSeq: null });
  });

  it('does not throw on a non-JSON-serializable payload (fail-open, records _unserializable)', () => {
    const c = {};
    c.self = c; // circular — JSON.stringify would throw
    let entry;
    expect(() => {
      entry = db.appendAuditEvent('action_dispatched', 'op', c);
    }).not.toThrow();
    expect(entry.payload).toMatchObject({ _unserializable: true });
    reloadFromDisk();
    const chain = db.getAuditChain();
    expect(chain[0].payload).toMatchObject({ _unserializable: true });
    expect(db.verifyAuditChain()).toEqual({ ok: true, brokenAtSeq: null });
  });

  it('handles a null or omitted payload across a restart', () => {
    db.appendAuditEvent('action_dispatched', 'op'); // no payload arg
    db.appendAuditEvent('action_dispatched', 'op', null);
    reloadFromDisk();
    const chain = db.getAuditChain();
    expect(chain[0].payload).toEqual({});
    expect(chain[1].payload).toEqual({});
    expect(db.verifyAuditChain()).toEqual({ ok: true, brokenAtSeq: null });
  });
});
