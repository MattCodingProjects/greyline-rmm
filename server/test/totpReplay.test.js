// totpReplay.test.js
//
// A TOTP code is valid for a ~90s window (±1 step). Without single-use tracking
// the same code authenticates more than once in that window, so an observed code
// (shoulder-surf, session capture) can be replayed from another IP to bypass MFA.
// consumeTotp() verifies AND atomically consumes a code per user, defeating replay.

import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const totp = require('../totp.js');

describe('consumeTotp single-use enforcement', () => {
  it('accepts a valid code once and rejects an immediate replay by the same user', () => {
    const secret = totp.generateSecret();
    const t = 1_700_000_000; // fixed epoch seconds
    const code = totp.totp(secret, t);

    expect(totp.consumeTotp('user-1', secret, code, { t })).toBe(true);
    expect(totp.consumeTotp('user-1', secret, code, { t })).toBe(false); // replay
  });

  it('rejects an invalid code', () => {
    const secret = totp.generateSecret();
    const t = 1_700_000_000;
    expect(totp.consumeTotp('user-1', secret, '000000', { t })).toBe(false);
  });

  it('does not cross-contaminate consumption between users', () => {
    const secret = totp.generateSecret();
    const t = 1_700_000_500;
    const code = totp.totp(secret, t);

    expect(totp.consumeTotp('user-a', secret, code, { t })).toBe(true);
    // A different user presenting the same digits is still a first use for them.
    expect(totp.consumeTotp('user-b', secret, code, { t })).toBe(true);
  });

  it('blocks replay of a near-future code across its FULL ±window validity (off-by-one-step regression)', () => {
    const secret = totp.generateSecret();
    const step = 30;
    const t0 = 30 * 56_666_733; // exact multiple of step → start of step C
    const futureCode = totp.totp(secret, t0 + step); // code for counter C+1

    // Consumed at the very start of step C, a C+1 code stays valid until ~t0+90s
    // (it is still accepted at counter C+2). The reservation must cover that whole
    // span — a 60s reservation leaves a 30s replay gap.
    expect(totp.consumeTotp('user-q', secret, futureCode, { t: t0 })).toBe(true);
    expect(totp.consumeTotp('user-q', secret, futureCode, { t: t0 + 61 })).toBe(false);
  });

  it('allows the same digits again after the validity window passes', () => {
    const secret = totp.generateSecret();
    const t = 1_700_001_000;
    const code = totp.totp(secret, t);

    expect(totp.consumeTotp('user-1', secret, code, { t })).toBe(true);
    // Far in the future the reservation has expired; even if the digits recur
    // (different counter) they are accepted as a fresh use.
    const later = t + 3600;
    const futureCode = totp.totp(secret, later);
    expect(totp.consumeTotp('user-1', secret, futureCode, { t: later })).toBe(true);
  });
});
