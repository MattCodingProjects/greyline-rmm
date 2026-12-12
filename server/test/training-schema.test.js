import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parseModulePayload, parsePackCreatePayload, parseNarrativePayload, parseSessionPayload, TrainingSchemaError } = require('../security/training/schema.js');

describe('parseModulePayload', () => {
  const ok = { slug: 'my-module', title: 'T', summary: 'S', sections: [{ heading: 'H', body: 'B' }] };
  it('accepts a valid module and trims strings', () => {
    const m = parseModulePayload({ ...ok, title: '  T  ' });
    expect(m.title).toBe('T');
    expect(m.sections).toHaveLength(1);
  });
  it('rejects bad slugs, missing titles, oversized and non-array sections', () => {
    expect(() => parseModulePayload({ ...ok, slug: 'Bad Slug!' })).toThrow(TrainingSchemaError);
    expect(() => parseModulePayload({ ...ok, title: '' })).toThrow(TrainingSchemaError);
    expect(() => parseModulePayload({ ...ok, sections: 'nope' })).toThrow(TrainingSchemaError);
    expect(() => parseModulePayload({ ...ok, sections: Array.from({ length: 11 }, () => ({ heading: 'H', body: 'B' })) })).toThrow(TrainingSchemaError);
    expect(() => parseModulePayload({ ...ok, sections: [{ heading: 'H', body: 'x'.repeat(4001) }] })).toThrow(TrainingSchemaError);
  });
  it('allows an empty sections array (a stub module being drafted)', () => {
    expect(parseModulePayload({ ...ok, sections: [] }).sections).toEqual([]);
  });
});

describe('parsePackCreatePayload', () => {
  it('requires companyId and a non-empty moduleIds array', () => {
    expect(parsePackCreatePayload({ companyId: 'c', moduleIds: ['m1'] })).toEqual({ companyId: 'c', moduleIds: ['m1'] });
    expect(() => parsePackCreatePayload({ companyId: '', moduleIds: ['m1'] })).toThrow(TrainingSchemaError);
    expect(() => parsePackCreatePayload({ companyId: 'c', moduleIds: [] })).toThrow(TrainingSchemaError);
    expect(() => parsePackCreatePayload({ companyId: 'c', moduleIds: 'm1' })).toThrow(TrainingSchemaError);
  });
});

describe('parseNarrativePayload', () => {
  it('accepts overview + moduleIntros, clipping to caps; empty is valid', () => {
    const n = parseNarrativePayload({ overview: ' O ', moduleIntros: { 'phishing-recognition': ' I ' } });
    expect(n).toEqual({ overview: 'O', moduleIntros: { 'phishing-recognition': 'I' } });
    expect(parseNarrativePayload({})).toEqual({ overview: '', moduleIntros: {} });
    expect(parseNarrativePayload({ overview: 'x'.repeat(5000) }).overview).toHaveLength(4000);
  });
  it('rejects non-string intros', () => {
    expect(() => parseNarrativePayload({ moduleIntros: { a: 42 } })).toThrow(TrainingSchemaError);
  });
});

describe('parseSessionPayload', () => {
  const now = 1_000_000_000_000;
  const ok = { companyId: 'c', deliveredAt: now - 1000, topics: ['phishing'], audienceCount: 10 };
  it('accepts a valid session', () => {
    const s = parseSessionPayload({ ...ok, notes: ' n ', packId: 'p1' }, now);
    expect(s).toEqual({ companyId: 'c', packId: 'p1', deliveredAt: now - 1000, topics: ['phishing'], audienceCount: 10, notes: 'n' });
  });
  it('rejects future deliveredAt, bad audienceCount, bad topics', () => {
    expect(() => parseSessionPayload({ ...ok, deliveredAt: now + 60_000 }, now)).toThrow(/future/);
    expect(() => parseSessionPayload({ ...ok, audienceCount: -1 }, now)).toThrow(TrainingSchemaError);
    expect(() => parseSessionPayload({ ...ok, audienceCount: 1.5 }, now)).toThrow(TrainingSchemaError);
    expect(() => parseSessionPayload({ ...ok, topics: 'phishing' }, now)).toThrow(TrainingSchemaError);
    expect(() => parseSessionPayload({ ...ok, topics: Array.from({ length: 21 }, (_, i) => `t${i}`) }, now)).toThrow(TrainingSchemaError);
  });
});
