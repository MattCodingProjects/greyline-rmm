import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { validateActionPayload } from '../middleware/validateActionPayload.js';
import { getImpact } from '../data/actionMeta.js';

const require = createRequire(import.meta.url);

describe('containment action validation', () => {
  it('isolate_host accepts empty payload', () => {
    expect(validateActionPayload('isolate_host', {})).toEqual({ ok: true });
  });
  it('isolate_host accepts allowHosts array of hostnames', () => {
    expect(validateActionPayload('isolate_host', { allowHosts: ['monitor.example.com'] })).toEqual({ ok: true });
  });
  it('isolate_host rejects a bad host', () => {
    expect(validateActionPayload('isolate_host', { allowHosts: ['bad host!'] }).ok).toBe(false);
  });
  it('release_host accepts empty payload', () => {
    expect(validateActionPayload('release_host', {})).toEqual({ ok: true });
  });
  it('kill_encryptor accepts empty payload (heuristic mode)', () => {
    expect(validateActionPayload('kill_encryptor', {})).toEqual({ ok: true });
  });
  it('kill_encryptor accepts pids', () => {
    expect(validateActionPayload('kill_encryptor', { pids: [1234] })).toEqual({ ok: true });
  });
  it('kill_encryptor rejects a non-integer pid', () => {
    expect(validateActionPayload('kill_encryptor', { pids: [0] }).ok).toBe(false);
  });
  it('kill_encryptor accepts a valid names array', () => {
    expect(validateActionPayload('kill_encryptor', { names: ['svchost.exe'] })).toEqual({ ok: true });
  });
  it('kill_encryptor rejects a bad name (path traversal / metacharacters)', () => {
    expect(validateActionPayload('kill_encryptor', { names: ['../evil'] }).ok).toBe(false);
  });
  it('every containment type has impact metadata', () => {
    for (const t of ['isolate_host', 'release_host', 'kill_encryptor']) {
      expect(getImpact(t)).toBeTruthy();
    }
  });
});

describe('containment tenant scope', () => {
  let assertCanActOn;
  let prevDbFile;
  let prevDbKey;
  let tmpDir;

  beforeEach(() => {
    prevDbFile = process.env.DB_FILE;
    prevDbKey = process.env.DB_KEY;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-containment-'));
    process.env.DB_FILE = path.join(tmpDir, 'greyline.json');
    process.env.DB_KEY = 'test-db-key-containment';
    delete require.cache[require.resolve('../db.js')];
    delete require.cache[require.resolve('../routes/actions.js')];
    ({ assertCanActOn } = require('../routes/actions.js'));
  });

  afterEach(() => {
    if (prevDbFile === undefined) { delete process.env.DB_FILE; } else { process.env.DB_FILE = prevDbFile; }
    if (prevDbKey === undefined) { delete process.env.DB_KEY; } else { process.env.DB_KEY = prevDbKey; }
    if (tmpDir) { fs.rmSync(tmpDir, { recursive: true, force: true }); tmpDir = undefined; }
  });

  it('containment respects tenant scope (orchestrator cross-tenant -> 403)', () => {
    const r = assertCanActOn({ role: 'orchestrator', companyId: 'A' }, { id: 'd1', companyId: 'B' });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(403);
  });
});
