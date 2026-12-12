// server/test/soc-notify.test.js
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db, notify, email;
let sent;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-socnot-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../email.js')];
  delete require.cache[require.resolve('../security/soc/notify.js')];
  db = require('../db.js');
  email = require('../email.js');
  notify = require('../security/soc/notify.js');
  sent = [];
  email._setTransporterForTest({ sendMail: async (opts) => { sent.push(opts); } });
});

function mkCompany(over = {}) {
  return db.createCompany({ name: 'Acme', ...over });
}
function mkIncident(companyId, severity = 'CRITICAL', extra = {}) {
  const row = db.createIncident({ companyId, severity, title: 'Ransomware canary tripped — LAPTOP-1', signalRef: { kind: 'endpoint_alert', refId: 1 }, correlationKeys: ['client:c1'], signalAt: 1000 });
  return Object.assign(row, extra);
}

describe('maybeNotifyIncident', () => {
  it('sends once for a CRITICAL open, stamps notifiedAt, audits', async () => {
    const co = mkCompany();
    const inc = mkIncident(co.id);
    expect(await notify.maybeNotifyIncident(inc, db, 'opened')).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain('[INCIDENT]');
    expect(sent[0].subject).toContain('Acme');
    expect(sent[0].text).toContain('Ransomware canary tripped');
    expect(db.getIncidentById(inc.id).notifiedAt).toBeTypeOf('number');
    // second call: already stamped → no-op
    expect(await notify.maybeNotifyIncident(db.getIncidentById(inc.id), db, 'opened')).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('never sends for WARNING/INFO', async () => {
    const co = mkCompany();
    expect(await notify.maybeNotifyIncident(mkIncident(co.id, 'WARNING'), db, 'opened')).toBe(false);
    expect(await notify.maybeNotifyIncident(mkIncident(co.id, 'INFO'), db, 'opened')).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('escalation trigger uses its own stamp', async () => {
    const co = mkCompany();
    const inc = mkIncident(co.id);
    await notify.maybeNotifyIncident(inc, db, 'opened');
    expect(await notify.maybeNotifyIncident(db.getIncidentById(inc.id), db, 'escalated')).toBe(true);
    expect(sent).toHaveLength(2);
    expect(sent[1].subject).toContain('ESCALATED');
    expect(await notify.maybeNotifyIncident(db.getIncidentById(inc.id), db, 'escalated')).toBe(false);
    expect(sent).toHaveLength(2);
  });

  it('respects notifyEnabled and empty notifyEmails', async () => {
    const off = db.createCompany({ name: 'Off' });
    db.updateCompany(off.id, { notifyEnabled: false });
    expect(await notify.maybeNotifyIncident(mkIncident(off.id), db, 'opened')).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('includes the AI summary only when assessment is done', async () => {
    const co = mkCompany();
    const inc = mkIncident(co.id);
    db.updateIncidentAssessment(inc.id, { state: 'done', assessment: { summary: 'THE AI STORY', recommendedAction: 'act', confidence: 80, model: 'm', assessedAt: 1 } });
    await notify.maybeNotifyIncident(db.getIncidentById(inc.id), db, 'opened');
    expect(sent[0].text).toContain('THE AI STORY');
    const inc2 = mkIncident(co.id);
    await notify.maybeNotifyIncident(inc2, db, 'opened');
    expect(sent[1].text).not.toContain('THE AI STORY');
    expect(sent[1].text).toContain('assessment pending');
  });

  it('send failure returns false, does not stamp, does not throw', async () => {
    email._setTransporterForTest({ sendMail: async () => { throw new Error('smtp down'); } });
    const co = mkCompany();
    const inc = mkIncident(co.id);
    expect(await notify.maybeNotifyIncident(inc, db, 'opened')).toBe(false);
    expect(db.getIncidentById(inc.id).notifiedAt).toBeNull();
  });
});
