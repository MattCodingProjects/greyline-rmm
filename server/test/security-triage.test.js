import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { triageFinding } = require('../security/triage.js');
const finding = { fingerprint: 'fp', severity: 'CRITICAL', category: 'SECURITY', deviceIp: '10.0.0.1', title: 't', message: 'CVE-2011-2523 affects vsftpd', recommendation: 'Replace. (CVSS 10.0)', cveId: 'CVE-2011-2523', cvss: 10 };

describe('triageFinding', () => {
  it('parses a valid decision', async () => {
    const deps = { model: 'm', llm: async () => JSON.stringify({ action: 'escalate', reason: 'rce', confidence: 96 }) };
    const r = await triageFinding(finding, deps);
    expect(r.action).toBe('escalate'); expect(r.confidence).toBe(96); expect(r.model).toBe('m');
  });
  it('degrades to escalate/0 when llm throws', async () => {
    const r = await triageFinding(finding, { model: 'm', llm: async () => { throw new Error('down'); } });
    expect(r.action).toBe('escalate'); expect(r.confidence).toBe(0); expect(r.reason).toMatch(/human review/i);
  });
  it('degrades on unparseable output', async () => {
    const r = await triageFinding(finding, { model: 'm', llm: async () => 'not json' });
    expect(r.action).toBe('escalate'); expect(r.confidence).toBe(0);
  });
  it('degrades on invalid action', async () => {
    const r = await triageFinding(finding, { model: 'm', llm: async () => JSON.stringify({ action: 'delete', reason: 'x', confidence: 90 }) });
    expect(r.action).toBe('escalate'); expect(r.confidence).toBe(0);
  });
  it('clamps non-numeric confidence to 0', async () => {
    const r = await triageFinding(finding, { model: 'm', llm: async () => JSON.stringify({ action: 'escalate', reason: 'x', confidence: 'high' }) });
    expect(r.confidence).toBe(0);
  });
});
