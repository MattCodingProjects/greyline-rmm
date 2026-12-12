import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Smoke test for the read-only cutover readiness script: seed a DB, run the script as
// a subprocess, assert exit code + report. Exit 0 = ready, 1 = gaps, 2 = missing env.
const SCRIPT = path.join(__dirname, '..', 'scripts', 'enrollment-cutover-readiness.js');

function run(env) {
  try {
    const stdout = execFileSync('node', [SCRIPT], { env: { ...process.env, ...env }, encoding: 'utf8' });
    return { code: 0, stdout };
  } catch (e) {
    return { code: e.status, stdout: (e.stdout || '').toString() };
  }
}

let dbFile, DB_KEY;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-readiness-'));
  dbFile = path.join(tmp, 'greyline.json');
  DB_KEY = 'test-db-key-readiness';
});

function seed(fn) {
  process.env.DB_FILE = dbFile;
  process.env.DB_KEY = DB_KEY;
  delete require.cache[require.resolve('../db.js')];
  const db = require('../db.js');
  fn(db);
}

describe('enrollment-cutover-readiness script', () => {
  it('exits 2 when DB_FILE/DB_KEY are absent', () => {
    const r = run({ DB_FILE: '', DB_KEY: '' });
    expect(r.code).toBe(2);
  });

  it('READY (exit 0) when there are no companies', () => {
    seed(() => {});
    const r = run({ DB_FILE: dbFile, DB_KEY });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/READY/);
  });

  it('READY (exit 0) when every company has a valid code', () => {
    seed((db) => {
      const co = db.createCompany({ name: 'Acme' });
      db.createEnrollmentCode({ codeHash: 'h1', companyId: co.id, companyName: co.name, maxUses: 5, expiresAt: Date.now() + 864e5, createdBy: 'admin' });
    });
    const r = run({ DB_FILE: dbFile, DB_KEY });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/READY/);
  });

  it('flags GAPS (exit 1) for a company with no valid code (expired/exhausted count as none)', () => {
    seed((db) => {
      const covered = db.createCompany({ name: 'Covered' });
      db.createEnrollmentCode({ codeHash: 'h1', companyId: covered.id, companyName: covered.name, maxUses: 5, expiresAt: Date.now() + 864e5, createdBy: 'admin' });
      const gapped = db.createCompany({ name: 'NoCode' });
      // an EXPIRED code must not count as coverage
      db.createEnrollmentCode({ codeHash: 'h2', companyId: gapped.id, companyName: gapped.name, maxUses: 5, expiresAt: Date.now() - 1000, createdBy: 'admin' });
    });
    const r = run({ DB_FILE: dbFile, DB_KEY });
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/GAPS/);
    expect(r.stdout).toMatch(/NoCode/);
  });
});
