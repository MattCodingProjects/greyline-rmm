import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parseEdrPayload, EdrSchemaError } = require('../security/edr/schema.js');

describe('parseEdrPayload', () => {
  it('accepts a valid envelope', () => {
    const p = parseEdrPayload({ provider: 'defender', alerts: [{ id: 'a' }] });
    expect(p.provider).toBe('defender');
    expect(p.alerts).toHaveLength(1);
  });
  it('rejects non-object, missing provider, non-array alerts', () => {
    expect(() => parseEdrPayload(null)).toThrow(EdrSchemaError);
    expect(() => parseEdrPayload({ alerts: [] })).toThrow(EdrSchemaError);
    expect(() => parseEdrPayload({ provider: 'defender' })).toThrow(EdrSchemaError);
  });
  it('caps the batch at 1000 alerts', () => {
    const alerts = Array.from({ length: 1001 }, (_, i) => ({ id: String(i) }));
    expect(() => parseEdrPayload({ provider: 'defender', alerts })).toThrow(/max 1000/);
  });
});
