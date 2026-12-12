import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ec = require('../enrollmentCodes.js');

describe('enrollment code generation', () => {
  it('produces GRY-XXXX-XXXX in the Crockford alphabet', () => {
    for (let i = 0; i < 50; i++) {
      const code = ec.generateEnrollmentCode();
      expect(code).toMatch(/^GRY-[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}$/);
    }
  });
  it('is effectively unique across many draws', () => {
    const seen = new Set();
    for (let i = 0; i < 1000; i++) seen.add(ec.generateEnrollmentCode());
    expect(seen.size).toBe(1000);
  });
  it('normalizes case and spacing before hashing', () => {
    expect(ec.normalizeCode(' gry-7f3k-9qx2 ')).toBe('GRY-7F3K-9QX2');
    expect(ec.hashEnrollmentCode('gry-7f3k-9qx2')).toBe(ec.hashEnrollmentCode('GRY-7F3K-9QX2'));
    expect(ec.hashEnrollmentCode('GRY-7F3K-9QX2')).toHaveLength(64);
  });
});

describe('validateCodeRecord', () => {
  const base = { revoked: false, expiresAt: 2000, maxUses: 3, usedCount: 0 };
  it('ok for a fresh code', () => {
    expect(ec.validateCodeRecord(base, 1000)).toEqual({ ok: true });
  });
  it('not_found when undefined', () => {
    expect(ec.validateCodeRecord(undefined, 1000)).toEqual({ ok: false, reason: 'not_found' });
  });
  it('revoked / expired / exhausted', () => {
    const revoked = ec.validateCodeRecord({ ...base, revoked: true }, 1000);
    expect(revoked.ok).toBe(false);
    expect(revoked.reason).toBe('revoked');
    const expired = ec.validateCodeRecord({ ...base, expiresAt: 500 }, 1000);
    expect(expired.ok).toBe(false);
    expect(expired.reason).toBe('expired');
    const exhausted = ec.validateCodeRecord({ ...base, usedCount: 3 }, 1000);
    expect(exhausted.ok).toBe(false);
    expect(exhausted.reason).toBe('exhausted');
  });
  it('honors precedence when multiple conditions are true', () => {
    // revoked outranks expired
    expect(ec.validateCodeRecord({ ...base, revoked: true, expiresAt: 500 }, 1000).reason).toBe('revoked');
    // expired outranks exhausted
    expect(ec.validateCodeRecord({ ...base, expiresAt: 500, usedCount: 3 }, 1000).reason).toBe('expired');
  });
});
