import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { draftNarrative } = require('../security/ir/narrative.js');
const { draftPersonalisation } = require('../security/training/personalise.js');
const { triageEmailEvent } = require('../security/email/triage.js');

// Capture the system prompt by standing in for the LLM.
function capture() {
  const seen = { system: null };
  const llm = async (messages) => {
    seen.system = messages.find((m) => m.role === 'system').content;
    return '{}';
  };
  return { seen, deps: { llm, model: 'test' } };
}

const HOUSE_STYLE = 'Do not use em-dashes';

const incident = { title: 'Ransomware on ws-1', severity: 'CRITICAL', createdAt: 1000 };
const signals = [{ kind: 'edr_alert', title: 'Ransomware behavior', occurredAt: 1000, missing: false }];
const runbook = { phases: [{ title: 'Detection', completedAt: 2000, steps: [{ title: 'Confirm', status: 'done', note: '' }] }] };
const pack = {
  signalSnapshot: {
    periodDays: 90,
    emailThreats: { total: 0, delivered: 0, byType: {} },
    vulnFindings: { open: 0, bySeverity: {} },
    edrAlerts: { total: 0, active: 0 },
    incidents: { opened: 0, critical: 0 },
  },
  modules: [{ slug: 'phishing-recognition', title: 'Recognising phishing', summary: 'x' }],
};
const emailEvent = { type: 'phishing', severity: 'WARNING', action: 'delivered', sender: 'a@b', recipient: 'c@d', subject: 's' };

describe('client-facing prompts carry the house style', () => {
  it('IR narrative prompt asks for no em-dashes', async () => {
    const { seen, deps } = capture();
    await draftNarrative(incident, signals, runbook, deps);
    expect(seen.system).toContain(HOUSE_STYLE);
  });

  it('training personalisation prompt asks for no em-dashes', async () => {
    const { seen, deps } = capture();
    await draftPersonalisation(pack, 'Demo Co', deps);
    expect(seen.system).toContain(HOUSE_STYLE);
  });

  it('email triage prompt asks for no em-dashes', async () => {
    const { seen, deps } = capture();
    await triageEmailEvent(emailEvent, deps);
    expect(seen.system).toContain(HOUSE_STYLE);
  });
});
