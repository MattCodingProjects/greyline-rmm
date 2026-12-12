// server/test/email-db.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-emaildb-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});
const ev = (id, action, cls) => ({ externalId: id, type: 'phishing', severity: 'WARNING', sender: 'a@b', recipient: 'c@d', subject: 's', action, detectedAt: 1000, provider: 'm365', triage: cls ? { class: cls, reason: 'r', confidence: 90, model: 'm' } : null });

describe('email db helpers', () => {
  it('stores events company-scoped and computes stats', () => {
    db.createEmailEvents({ companyId: 'co-A', events: [ev('1', 'blocked', null), ev('2', 'delivered', 'escalate'), ev('3', 'quarantined', 'notable')] });
    const rows = db.listEmailEvents('co-A', { limit: 50 });
    expect(rows).toHaveLength(3);
    const stats = db.getEmailEventStats('co-A', 0);
    expect(stats.total).toBe(3);
    expect(stats.blocked).toBe(1);
    expect(stats.quarantined).toBe(1);
    expect(stats.delivered).toBe(1);
    expect(stats.escalated).toBe(1);
    expect(db.listEmailEvents('co-OTHER', { limit: 50 })).toHaveLength(0); // isolation
  });
  it('marks an event reviewed', () => {
    db.createEmailEvents({ companyId: 'co-A', events: [ev('1', 'delivered', 'escalate')] });
    const id = db.listEmailEvents('co-A', { limit: 1 })[0].id;
    expect(db.markEmailEventReviewed(id).reviewed).toBe(true);
    expect(db.markEmailEventReviewed('nope')).toBeNull();
  });
  it('_emailEventToApi strips companyId, triageModel, createdAt', () => {
    const { rows } = db.createEmailEvents({ companyId: 'co-A', events: [ev('1', 'delivered', 'escalate')] });
    const dto = db._emailEventToApi(rows[0]);
    expect(dto.companyId).toBeUndefined();
    expect(dto.triageModel).toBeUndefined();
    expect(dto.createdAt).toBeUndefined();
    expect(dto.id).toBe(rows[0].id);
    expect(dto.externalId).toBe('1');
    expect(dto.subject).toBe('s');
    expect(dto.action).toBe('delivered');
    expect(dto.triageClass).toBe('escalate');
    expect(dto.triageConfidence).toBe(90);
    expect(dto.reviewed).toBe(false);
  });
});
