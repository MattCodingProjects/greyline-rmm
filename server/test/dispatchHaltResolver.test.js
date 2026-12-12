import { describe, it, expect, beforeEach, afterEach, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let db;
let resolveHalt;

const client = { id: 'dev-1', companyId: 'co-1' };

beforeAll(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-dispatch-halt-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-dispatch-halt';
  process.env.NODE_ENV = 'test';
  db = require('../db');
  ({ resolveHalt } = require('../dispatchHalt.js'));
});

describe('resolveHalt', () => {
  beforeEach(() => { db._resetForTests(); delete process.env.GREYLINE_DISPATCH_HALT; });
  afterEach(() => { delete process.env.GREYLINE_DISPATCH_HALT; });

  it('allows when nothing halted', () => {
    expect(resolveHalt(client, 'iisreset')).toEqual({ halted: false, scope: null });
  });
  it('env backstop halts everything including read-only', () => {
    process.env.GREYLINE_DISPATCH_HALT = '1';
    expect(resolveHalt(client, 'iisreset')).toEqual({ halted: true, scope: 'env' });
    expect(resolveHalt(client, 'disk_usage')).toEqual({ halted: true, scope: 'env' });
  });
  it('fleet db halt blocks mutating but exempts read-only', () => {
    db.setDispatchHalt('fleet', null, true, { by: 'matt' });
    expect(resolveHalt(client, 'iisreset')).toEqual({ halted: true, scope: 'fleet' });
    expect(resolveHalt(client, 'disk_usage')).toEqual({ halted: false, scope: null });
  });
  it('company halt blocks only that company', () => {
    db.setDispatchHalt('company', 'co-1', true, { by: 'matt' });
    expect(resolveHalt(client, 'iisreset').halted).toBe(true);
    expect(resolveHalt({ id: 'dev-2', companyId: 'co-2' }, 'iisreset').halted).toBe(false);
  });
  it('client halt blocks only that device', () => {
    db.setDispatchHalt('client', 'dev-1', true, { by: 'matt' });
    expect(resolveHalt(client, 'iisreset')).toEqual({ halted: true, scope: 'client' });
    expect(resolveHalt({ id: 'dev-2', companyId: 'co-1' }, 'iisreset').halted).toBe(false);
  });
});
