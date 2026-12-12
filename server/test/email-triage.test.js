import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { triageEmailEvent } = require('../security/email/triage.js');
const event = { externalId: 'x', type: 'phishing', severity: 'CRITICAL', sender: 'ceo@democlientt.local', recipient: 'finance@democlient.local', subject: 'Quick favour', action: 'delivered', detectedAt: 1, provider: 'm365' };

describe('triageEmailEvent', () => {
  it('parses a valid decision', async () => {
    const deps = { model: 'm', llm: async () => JSON.stringify({ class: 'escalate', reason: 'CEO impersonation, delivered', confidence: 95 }) };
    const r = await triageEmailEvent(event, deps);
    expect(r.class).toBe('escalate'); expect(r.confidence).toBe(95); expect(r.model).toBe('m');
  });
  it('degrades to notable/0 when llm throws', async () => {
    const r = await triageEmailEvent(event, { model: 'm', llm: async () => { throw new Error('down'); } });
    expect(r.class).toBe('notable'); expect(r.confidence).toBe(0); expect(r.reason).toMatch(/review/i);
  });
  it('degrades on unparseable output and clamps bad confidence', async () => {
    const r1 = await triageEmailEvent(event, { model: 'm', llm: async () => 'not json' });
    expect(r1.class).toBe('notable');
    const r2 = await triageEmailEvent(event, { model: 'm', llm: async () => JSON.stringify({ class: 'escalate', reason: 'x', confidence: 'high' }) });
    expect(r2.confidence).toBe(0);
  });
  it('degrades on invalid class', async () => {
    const r = await triageEmailEvent(event, { model: 'm', llm: async () => JSON.stringify({ class: 'nuke', reason: 'x', confidence: 90 }) });
    expect(r.class).toBe('notable');
  });
});
