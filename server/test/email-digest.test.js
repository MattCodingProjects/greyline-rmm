import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db, buildEmailDigest;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-emaildigest-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  ({ buildEmailDigest } = require('../security/email/digestData.js'));
});
const ev = (id, action, cls) => ({ externalId: id, type: 'phishing', severity: 'WARNING', sender: 'a@b', recipient: 'c@d', subject: 's', action, detectedAt: Date.now(), provider: 'm365', triage: cls ? { class: cls, reason: 'r', confidence: 90, model: 'm' } : null });

describe('buildEmailDigest', () => {
  it('assembles stats + notable events', () => {
    db.createEmailEvents({ companyId: 'co', events: [ev('1', 'blocked', 'routine'), ev('2', 'delivered', 'escalate'), ev('3', 'quarantined', 'notable')] });
    const d = buildEmailDigest('co', 30, db, 'Demo Co');
    expect(d.company).toBe('Demo Co');
    expect(d.stats.total).toBe(3);
    expect(d.notable.map((e) => e.externalId).sort()).toEqual(['2', '3']); // notable + escalate, not routine
  });
  it('strips em-dashes from LLM triage reasons but never from quoted evidence', () => {
    db.createEmailEvents({ companyId: 'co', events: [{
      externalId: 'x1', type: 'phishing', severity: 'WARNING',
      sender: 'billing—invoices@acme.test',
      recipient: 'finance—team@acme.test',
      subject: 'Invoice overdue — action required',
      action: 'delivered', detectedAt: Date.now(), provider: 'm365',
      triage: { class: 'escalate', reason: 'Delivered phish — impersonates the finance team.', confidence: 90, model: 'm' },
    }] });
    const d = buildEmailDigest('co', 30, db, 'Demo Co');
    const e = d.notable.find((n) => n.externalId === 'x1');
    expect(e.triageReason).toBe('Delivered phish, impersonates the finance team.');
    // Evidence is quoted observation: byte-for-byte, em-dashes included.
    expect(e.subject).toBe('Invoice overdue — action required');
    expect(e.sender).toBe('billing—invoices@acme.test');
    expect(e.recipient).toBe('finance—team@acme.test');
  });
});
