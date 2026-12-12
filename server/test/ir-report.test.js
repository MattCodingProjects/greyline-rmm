import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db, buildPostIncidentReport, IrConflictError, snapshotTemplate, applyStepUpdate;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-irreport-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  ({ buildPostIncidentReport } = require('../security/ir/reportData.js'));
  ({ IrConflictError } = require('../security/ir/schema.js'));
  ({ snapshotTemplate, applyStepUpdate } = require('../security/ir/runbook.js'));
});

function setup() {
  const co = db.createCompany({ name: 'Acme' });
  const inc = db.createIncident({ companyId: co.id, severity: 'CRITICAL', title: 'Ransomware — ws-1', signalRef: { kind: 'edr_alert', refId: 'missing-ref' }, correlationKeys: [], signalAt: 1000 });
  const tpl = db.listIrTemplates().find((t) => t.incidentKindHint === 'generic');
  const rb = db.createIrRunbook({ companyId: co.id, incidentId: inc.id, templateId: tpl.id, templateName: tpl.name, phases: snapshotTemplate(tpl), actor: 'op@x' });
  return { co, inc, rb };
}

describe('buildPostIncidentReport', () => {
  it('refuses an active runbook with IrConflictError (409 path)', () => {
    const { rb } = setup();
    expect(() => buildPostIncidentReport(rb.id, db)).toThrow(IrConflictError);
  });
  it('null for unknown runbook', () => {
    expect(buildPostIncidentReport('nope', db)).toBeNull();
  });
  it('builds an honest report: T+ math from incident detection, not-applicable phases, approved-only narrative, popia iff flag', () => {
    const { inc, rb } = setup();
    // Close every step: phase 0 done at detection+30min; all other phases fully skipped.
    const detectionAt = inc.createdAt;
    rb.phases.forEach((p, pi) => p.steps.forEach((s, si) => {
      if (pi === 0) applyStepUpdate(rb, pi, si, { status: 'done', actor: 'op', now: detectionAt + 30 * 60000 });
      else applyStepUpdate(rb, pi, si, { status: 'skipped', note: 'not applicable in drill', actor: 'op', now: detectionAt + 40 * 60000 });
    }));
    db.persistIrRunbook(rb.id);
    db.completeIrRunbook(rb.id, 'op@x');
    db.updateIrRunbookNarrative(rb.id, { draft: 'AI DRAFT — never client-visible', model: 'm' });
    const report1 = buildPostIncidentReport(rb.id, db);
    expect(report1.narrative).toBeNull(); // draft alone must NOT surface
    db.updateIrRunbookNarrative(rb.id, { approved: 'What happened, approved.', approvedBy: 'op@x' });
    const report = buildPostIncidentReport(rb.id, db);
    expect(report.company).toBe('Acme');
    expect(report.narrative).toBe('What happened, approved.');
    expect(JSON.stringify(report)).not.toContain('AI DRAFT');
    const detection = report.timeline[0];
    expect(detection.applicable).toBe(true);
    expect(detection.actualOffsetMinutes).toBe(30);
    const skippedPhase = report.timeline[1];
    expect(skippedPhase.applicable).toBe(false); // no done steps → not applicable
    expect(skippedPhase.actualOffsetMinutes).toBeNull();
    expect(report.popia).toBeNull();
    db.updateIrRunbookMeta(rb.id, { popiaFlag: true });
    const withPopia = buildPostIncidentReport(rb.id, db);
    expect(withPopia.popia.guidance).toMatch(/not legal advice/i);
    expect(withPopia.signals.length).toBeGreaterThan(0); // hydrated (missing-ref renders as missing signal)
  });
  it('times a phase by its last DONE step, not a late SKIP that drags out completedAt (M9)', () => {
    const { inc, rb } = setup();
    const detectionAt = inc.createdAt;
    const pi = rb.phases.findIndex((p) => p.steps.length >= 2);
    expect(pi).toBeGreaterThanOrEqual(0);
    rb.phases.forEach((p, i) => p.steps.forEach((s, si) => {
      if (i === pi && si === 0) applyStepUpdate(rb, i, si, { status: 'done', actor: 'op', now: detectionAt + 10 * 60000 });
      else if (i === pi) applyStepUpdate(rb, i, si, { status: 'skipped', note: 'n/a', actor: 'op', now: detectionAt + 120 * 60000 });
      else applyStepUpdate(rb, i, si, { status: 'done', actor: 'op', now: detectionAt + 5 * 60000 });
    }));
    db.persistIrRunbook(rb.id);
    db.completeIrRunbook(rb.id, 'op@x');
    const phase = buildPostIncidentReport(rb.id, db).timeline[pi];
    expect(phase.applicable).toBe(true);
    expect(phase.actualOffsetMinutes).toBe(10); // last DONE step (+10), NOT the late skip (+120)
  });
  it('strips em-dashes from the approved narrative but never from incident evidence', () => {
    const { inc, rb } = setup();
    rb.phases.forEach((p, pi) => p.steps.forEach((s, si) =>
      applyStepUpdate(rb, pi, si, { status: 'done', actor: 'op', now: inc.createdAt + 60000 })));
    db.persistIrRunbook(rb.id);
    db.completeIrRunbook(rb.id, 'op@x');
    db.updateIrRunbookNarrative(rb.id, { approved: 'Greyline contained it — the client stayed open.', approvedBy: 'op@x' });
    db.updateIrRunbookMeta(rb.id, { recommendations: 'Rotate credentials — enforce MFA.' });
    const report = buildPostIncidentReport(rb.id, db);
    expect(report.narrative).toBe('Greyline contained it, the client stayed open.');
    expect(report.recommendations).toBe('Rotate credentials, enforce MFA.');
    // The incident title is quoted evidence and must survive verbatim.
    expect(report.incident.title).toBe('Ransomware — ws-1');
  });
});
