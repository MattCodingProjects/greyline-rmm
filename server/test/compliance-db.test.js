// server/test/compliance-db.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-compdb-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

describe('compliance attestation helpers', () => {
  it('returns an all-false default when none stored', () => {
    const a = db.getComplianceAttestation('co-A');
    expect(a.backupsTested).toBe(false);
    expect(a.mfaEnforced).toBe(false);
    expect(a.attestedBy).toBeNull();
  });
  it('upserts and reads back, attributed, company-scoped', () => {
    const saved = db.upsertComplianceAttestation('co-A', { backupsTested: true, mfaEnforced: true, encryptionAtRest: false, awarenessTraining: true, notes: 'quarterly restore test done' }, 'tech@greyline');
    expect(saved.backupsTested).toBe(true);
    expect(saved.attestedBy).toBe('tech@greyline');
    expect(typeof saved.attestedAt).toBe('number');
    expect(db.getComplianceAttestation('co-A').mfaEnforced).toBe(true);
    // update replaces, doesn't duplicate
    db.upsertComplianceAttestation('co-A', { backupsTested: false, mfaEnforced: true, encryptionAtRest: true, awarenessTraining: true, notes: '' }, 'tech2');
    expect(db.getComplianceAttestation('co-A').backupsTested).toBe(false);
    expect(db.getComplianceAttestation('co-A').encryptionAtRest).toBe(true);
    // isolation
    expect(db.getComplianceAttestation('co-OTHER').backupsTested).toBe(false);
  });
});
