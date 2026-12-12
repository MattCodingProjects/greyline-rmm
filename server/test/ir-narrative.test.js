import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { draftNarrative } = require('../security/ir/narrative.js');

const incident = { title: 'Ransomware behavior — ws-1', severity: 'CRITICAL', createdAt: 1000 };
const signals = [{ kind: 'edr_alert', title: 'Ransomware behavior detected — ws-1', occurredAt: 1000, missing: false }];
const runbook = { phases: [{ title: 'Containment', targetOffsetMinutes: 15, completedAt: 2000, steps: [{ title: 'Isolate host', status: 'done', actor: 'op', at: 2000, note: null }] }] };

describe('draftNarrative', () => {
  it('returns the LLM text as the draft, sliced', async () => {
    const r = await draftNarrative(incident, signals, runbook, { model: 'm', llm: async () => 'X'.repeat(5000) });
    expect(r.draft).toHaveLength(4000);
    expect(r.model).toBe('m');
  });
  it('never throws: LLM failure → null draft', async () => {
    const r = await draftNarrative(incident, signals, runbook, { model: 'm', llm: async () => { throw new Error('down'); } });
    expect(r.draft).toBeNull();
  });
  it('empty LLM reply → null draft (operator writes from scratch)', async () => {
    const r = await draftNarrative(incident, signals, runbook, { model: 'm', llm: async () => '   ' });
    expect(r.draft).toBeNull();
  });
});
