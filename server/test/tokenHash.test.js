import { describe, it, expect } from 'vitest';
import { generateAgentToken, hashAgentToken, safeEqual } from '../auth.js';

describe('agent token helpers', () => {
  it('generateAgentToken returns a 64-char hex string', () => {
    const t = generateAgentToken();
    expect(t).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hashAgentToken is deterministic and 64-char hex', () => {
    const t = 'a'.repeat(64);
    const h1 = hashAgentToken(t);
    const h2 = hashAgentToken(t);
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('different tokens produce different hashes', () => {
    expect(hashAgentToken('a'.repeat(64))).not.toBe(hashAgentToken('b'.repeat(64)));
  });
});

describe('safeEqual', () => {
  it('true for identical strings', () => {
    expect(safeEqual('s3cr3t-key', 's3cr3t-key')).toBe(true);
  });
  it('false for differing strings of equal length', () => {
    expect(safeEqual('s3cr3t-key', 's3cr3t-keX')).toBe(false);
  });
  it('false for differing lengths', () => {
    expect(safeEqual('short', 'longer-value')).toBe(false);
  });
  it('false for non-string inputs', () => {
    expect(safeEqual(undefined, 'x')).toBe(false);
    expect(safeEqual('x', null)).toBe(false);
    expect(safeEqual(123, 123)).toBe(false);
  });
});
