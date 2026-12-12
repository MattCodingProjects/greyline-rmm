import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { draftPersonalisation } = require('../security/training/personalise.js');

const PACK = {
  modules: [
    { slug: 'phishing-recognition', title: 'Recognising phishing', summary: 'Spot and report phish.', sections: [] },
    { slug: 'passwords-mfa', title: 'Passwords & MFA', summary: 'Unique passwords + MFA.', sections: [] },
  ],
  signalSnapshot: {
    periodDays: 90, generatedAt: 1,
    emailThreats: { total: 12, delivered: 3, blocked: 9, quarantined: 0, byType: { phishing: 12 } },
    vulnFindings: { open: 4, bySeverity: { CRITICAL: 1, WARNING: 3, INFO: 0 }, scannedAt: 1 },
    edrAlerts: { total: 2, active: 1, bySeverity: { HIGH: 2 } },
    incidents: { opened: 1, critical: 0 },
  },
};

describe('draftPersonalisation', () => {
  it('parses a strict-JSON LLM reply into overview + per-module intros', async () => {
    const reply = JSON.stringify({ overview: 'Your team saw 12 phishing attempts.', moduleIntros: { 'phishing-recognition': 'Three reached inboxes.', 'passwords-mfa': 'MFA matters here.', 'unknown-slug': 'dropped' } });
    const r = await draftPersonalisation(PACK, 'Demo Co', { llm: async () => reply, model: 'test-model' });
    expect(r.model).toBe('test-model');
    expect(r.draft.overview).toBe('Your team saw 12 phishing attempts.');
    expect(Object.keys(r.draft.moduleIntros).sort()).toEqual(['passwords-mfa', 'phishing-recognition']); // unknown slug dropped
  });
  it('tolerates markdown fences around the JSON', async () => {
    const reply = '```json\n' + JSON.stringify({ overview: 'O', moduleIntros: {} }) + '\n```';
    const r = await draftPersonalisation(PACK, 'Demo Co', { llm: async () => reply, model: 'm' });
    expect(r.draft.overview).toBe('O');
  });
  it('degrades to a null draft on LLM failure or unparseable output — never throws', async () => {
    expect((await draftPersonalisation(PACK, 'Demo Co', { llm: async () => { throw new Error('LLM_API_KEY is not set'); }, model: 'm' })).draft).toBeNull();
    expect((await draftPersonalisation(PACK, 'Demo Co', { llm: async () => 'not json at all', model: 'm' })).draft).toBeNull();
    expect((await draftPersonalisation(PACK, 'Demo Co', { llm: async () => JSON.stringify({ moduleIntros: {} }), model: 'm' })).draft).toBeNull(); // no overview
  });
  it('sends counts but never subjects/senders/usernames in the prompt', async () => {
    let sent = '';
    await draftPersonalisation(PACK, 'Demo Co', { llm: async (messages) => { sent = JSON.stringify(messages); return '{}'; }, model: 'm' });
    expect(sent).toContain('12');
    expect(sent).toContain('Demo Co');
    expect(sent).not.toMatch(/subject|sender|recipient|@/);
  });
});
