import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parseTemplatePayload, IrSchemaError } = require('../security/ir/schema.js');

const good = () => ({ name: 'T', incidentKindHint: 'generic', phases: [{ title: 'P', targetOffsetMinutes: 15, steps: [{ title: 'S', description: 'D' }] }] });

describe('parseTemplatePayload', () => {
  it('accepts a valid template and coerces nothing silently', () => {
    const t = parseTemplatePayload(good());
    expect(t.phases[0].steps[0].title).toBe('S');
  });
  it('rejects bad shapes', () => {
    expect(() => parseTemplatePayload(null)).toThrow(IrSchemaError);
    expect(() => parseTemplatePayload({ ...good(), name: '' })).toThrow(IrSchemaError);
    expect(() => parseTemplatePayload({ ...good(), incidentKindHint: 'malware' })).toThrow(IrSchemaError);
    expect(() => parseTemplatePayload({ ...good(), phases: [] })).toThrow(IrSchemaError);
    expect(() => parseTemplatePayload({ ...good(), phases: [{ title: 'P', targetOffsetMinutes: -1, steps: [{ title: 'S', description: '' }] }] })).toThrow(IrSchemaError);
    expect(() => parseTemplatePayload({ ...good(), phases: [{ title: 'P', targetOffsetMinutes: 0, steps: [] }] })).toThrow(IrSchemaError);
  });
  it('enforces caps', () => {
    const phases = Array.from({ length: 11 }, (_, i) => ({ title: 'P' + i, targetOffsetMinutes: 0, steps: [{ title: 'S', description: '' }] }));
    expect(() => parseTemplatePayload({ ...good(), phases })).toThrow(/phases/);
    const steps = Array.from({ length: 16 }, (_, i) => ({ title: 'S' + i, description: '' }));
    expect(() => parseTemplatePayload({ ...good(), phases: [{ title: 'P', targetOffsetMinutes: 0, steps }] })).toThrow(/steps/);
    expect(() => parseTemplatePayload({ ...good(), name: 'N'.repeat(121) })).toThrow(IrSchemaError);
  });
});
