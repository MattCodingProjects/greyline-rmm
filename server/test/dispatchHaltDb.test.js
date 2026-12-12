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
  process.env.DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-dispatch-halt-')), 'greyline.json');
  process.env.DB_KEY = 'test-key-dispatch-halt';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  db._resetForTests();
});

describe('dispatchHalt db', () => {

  it('defaults to nothing halted', () => {
    const s = db.getDispatchHalt();
    expect(s.fleet.halted).toBe(false);
    expect(s.companies).toEqual({});
    expect(s.clients).toEqual({});
  });
  it('sets and clears a fleet halt with metadata', () => {
    db.setDispatchHalt('fleet', null, true, { by: 'matt', reason: 'incident' });
    let s = db.getDispatchHalt();
    expect(s.fleet.halted).toBe(true);
    expect(s.fleet.by).toBe('matt');
    expect(s.fleet.reason).toBe('incident');
    expect(typeof s.fleet.at).toBe('string');
    db.setDispatchHalt('fleet', null, false, { by: 'matt' });
    expect(db.getDispatchHalt().fleet.halted).toBe(false);
  });
  it('sets a per-company and per-client halt', () => {
    db.setDispatchHalt('company', 'co-1', true, { by: 'matt' });
    db.setDispatchHalt('client', 'dev-1', true, { by: 'matt' });
    const s = db.getDispatchHalt();
    expect(s.companies['co-1'].halted).toBe(true);
    expect(s.clients['dev-1'].halted).toBe(true);
  });
  it('clearing a scoped halt removes the entry', () => {
    db.setDispatchHalt('client', 'dev-1', true, { by: 'matt' });
    db.setDispatchHalt('client', 'dev-1', false, { by: 'matt' });
    expect(db.getDispatchHalt().clients['dev-1']).toBeUndefined();
  });
});
