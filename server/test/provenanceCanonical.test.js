import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { canonicalize } = require('../provenance.js');

// GOLDEN ENVELOPE — this exact input must canonicalize identically in Node and Python.
const GOLDEN = {
  keyId: 'k1',
  type: 'iisreset',
  payload: { b: 2, a: 1, nested: { y: 'Y', x: 'X' } },
  clientId: 'dev-1',
  actionId: '00000000-0000-0000-0000-000000000001',
  issuedAt: 1750000000000,
};
const GOLDEN_STRING =
  '{"actionId":"00000000-0000-0000-0000-000000000001","clientId":"dev-1","issuedAt":1750000000000,"keyId":"k1","payload":{"a":1,"b":2,"nested":{"x":"X","y":"Y"}},"type":"iisreset"}';

describe('provenance canonicalize', () => {
  it('sorts keys recursively with no whitespace', () => {
    expect(canonicalize(GOLDEN)).toBe(GOLDEN_STRING);
  });
});
