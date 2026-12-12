import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { triageEdrAlert } = require('../security/edr/triage.js');

const alert = { title: 'Suspicious LSASS memory access', category: 'credentialAccess', vendorSeverity: 'medium', severity: 'WARNING', deviceName: 'ws-1', user: 'a@b.co' };

describe('triageEdrAlert', () => {
  it('parses a valid LLM reply', async () => {
    const deps = { model: 'm', llm: async () => 'noise {"class":"escalate","reason":"credential theft","confidence":92} noise' };
    const r = await triageEdrAlert(alert, deps);
    expect(r).toEqual({ class: 'escalate', reason: 'credential theft', confidence: 92, model: 'm' });
  });
  it('falls back to notable/human-review when the LLM throws', async () => {
    const r = await triageEdrAlert(alert, { model: 'm', llm: async () => { throw new Error('down'); } });
    expect(r.class).toBe('notable');
    expect(r.confidence).toBe(0);
  });
  it('falls back on unparseable or invalid-class replies', async () => {
    expect((await triageEdrAlert(alert, { model: 'm', llm: async () => 'no json here' })).class).toBe('notable');
    expect((await triageEdrAlert(alert, { model: 'm', llm: async () => '{"class":"harmless"}' })).class).toBe('notable');
  });
  it('clamps confidence to 0-100 and slices reason to 500 chars', async () => {
    const deps = { model: 'm', llm: async () => JSON.stringify({ class: 'notable', reason: 'R'.repeat(600), confidence: 250 }) };
    const r = await triageEdrAlert(alert, deps);
    expect(r.confidence).toBe(100);
    expect(r.reason).toHaveLength(500);
  });
});
