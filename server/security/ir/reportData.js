const { IrConflictError } = require('./schema.js');
const { hydrateSignalRefs } = require('../soc/hydrate.js');
const { stripEmDashes } = require('../reportText.js');

const POPIA_GUIDANCE = 'The operator has flagged that personal information may have been involved in this incident. '
  + 'Section 22 of the Protection of Personal Information Act requires a responsible party to notify the Information Regulator '
  + 'and affected data subjects as soon as reasonably possible where there are reasonable grounds to believe personal information '
  + 'has been accessed or acquired by an unauthorised person. Factors to weigh include what data was involved, whether it was '
  + 'encrypted or exfiltrated, and whether the exposure can be remediated before harm occurs. '
  + 'This section is guidance to support that decision. It is not a legal determination and not legal advice. '
  + 'Consult your legal adviser for the notification decision itself.';

function buildPostIncidentReport(runbookId, db) {
  const rb = db.getIrRunbookById(runbookId);
  if (!rb) return null;
  // A draft report on a live incident invites screenshots of an unfinished record.
  if (rb.status !== 'completed') throw new IrConflictError('report is available only for completed runbooks');
  const incident = db.getIncidentById(rb.incidentId);
  const company = db.getCompany(rb.companyId);
  const detectionAt = incident?.createdAt ?? rb.activatedAt;

  const timeline = rb.phases.map((p) => {
    // Time the phase against when its real WORK finished — the latest 'done'
    // step — not p.completedAt, which is stamped by the phase's last transition
    // and so is dragged out by a step SKIPPED hours later (M9). A phase with no
    // done step has no real completion time.
    const doneAts = p.steps.filter((s) => s.status === 'done' && typeof s.at === 'number').map((s) => s.at);
    const applicable = doneAts.length > 0;
    const phaseCompletedAt = applicable ? Math.max(...doneAts) : null;
    return {
      title: p.title,
      targetOffsetMinutes: p.targetOffsetMinutes,
      completedAt: phaseCompletedAt,
      // Honest timing: real durations from detection, or null — never synthesized.
      actualOffsetMinutes: phaseCompletedAt != null ? Math.max(0, Math.round((phaseCompletedAt - detectionAt) / 60000)) : null,
      applicable,
    };
  });

  return {
    company: company?.name ?? rb.companyId,
    incident: incident ? { id: incident.id, title: incident.title, severity: incident.severity } : { id: rb.incidentId, title: 'Incident record unavailable', severity: 'INFO' },
    detectionAt,
    completedAt: rb.completedAt,
    timeline,
    phases: rb.phases,
    narrative: stripEmDashes(rb.narrative.approved ?? null), // approved ONLY — the draft is never client-visible
    signals: incident ? hydrateSignalRefs(incident, db) : [],
    recommendations: stripEmDashes(rb.recommendations || ''),
    popia: rb.popiaFlag ? { guidance: POPIA_GUIDANCE } : null,
    generatedAt: Date.now(),
  };
}

module.exports = { buildPostIncidentReport };
