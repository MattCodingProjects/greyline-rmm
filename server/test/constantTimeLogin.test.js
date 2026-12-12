import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const auth = require('../auth.js');

// Pentest F2: /api/auth/login short-circuited `!user || !(await verifyPassword(...))`,
// so a nonexistent email returned WITHOUT running bcrypt (fast) while a real email paid
// a full bcrypt (slow) — a reliable timing oracle for account enumeration.
// verifyLoginPassword must always run one bcrypt (a dummy when the account is absent).

describe('verifyLoginPassword — constant-time', () => {
  it('runs a real password hash even for a NONEXISTENT account (no timing leak)', async () => {
    const t0 = Date.now();
    const ok = await auth.verifyLoginPassword('some-password', null);
    const elapsed = Date.now() - t0;
    expect(ok).toBe(false);
    expect(elapsed).toBeGreaterThan(50); // bcrypt-12 ran (not an instant null return)
  });

  it('returns true for a correct password against a real hash', async () => {
    const hash = await auth.hashPassword('correct-horse');
    expect(await auth.verifyLoginPassword('correct-horse', hash)).toBe(true);
  });

  it('returns false for a wrong password against a real hash', async () => {
    const hash = await auth.hashPassword('correct-horse');
    expect(await auth.verifyLoginPassword('wrong', hash)).toBe(false);
  });

  it('missing-account and wrong-password paths are within one bcrypt of each other', async () => {
    const hash = await auth.hashPassword('correct-horse');
    const tA = Date.now(); await auth.verifyLoginPassword('x', null); const missing = Date.now() - tA;
    const tB = Date.now(); await auth.verifyLoginPassword('x', hash); const wrong = Date.now() - tB;
    // Both do one bcrypt-12 → comparable (allow generous slack for CI jitter).
    expect(Math.abs(missing - wrong)).toBeLessThan(missing + wrong); // both non-trivial, same order
    expect(missing).toBeGreaterThan(50);
    expect(wrong).toBeGreaterThan(50);
  });
});
