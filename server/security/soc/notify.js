// Consolidated incident email — the "A+" additive path. Fires ONLY for
// CRITICAL incidents (created-critical or escalated-to-critical), once ever
// per trigger, through the existing per-company notify settings. The existing
// per-alert notifyIfNeeded path is untouched; worst case is one redundant
// email, never a missing one.
const email = require('../../email.js');
const { hydrateSignalRefs } = require('./hydrate.js');

const STAMP = { opened: 'notifiedAt', escalated: 'escalationNotifiedAt' };

async function maybeNotifyIncident(incident, db, trigger) {
  try {
    const stampField = STAMP[trigger];
    if (!stampField) return false;
    if (incident.severity !== 'CRITICAL') return false;
    if (incident[stampField]) return false;
    const company = db.getCompany(incident.companyId);
    if (!company || !company.notifyEnabled) return false;
    if (!company.notifyEmails || company.notifyEmails.length === 0) return false;

    const signals = hydrateSignalRefs(incident, db);
    const prefix = trigger === 'escalated' ? '[INCIDENT ESCALATED]' : '[INCIDENT]';
    const subject = `${prefix} CRITICAL — ${incident.title} (${company.name})`;
    const lines = [
      `Company:   ${company.name}`,
      `Severity:  ${incident.severity}`,
      `Incident:  ${incident.title}`,
      `Signals:   ${signals.length}`,
      '',
      ...signals.map((s, i) => `  ${i + 1}. [${s.kind}] ${s.missing ? '(unavailable)' : `${s.severity} — ${s.title}`}`),
      '',
      incident.assessmentState === 'done' && incident.assessment
        ? `AI assessment: ${incident.assessment.summary}\nRecommended: ${incident.assessment.recommendedAction}`
        : 'AI assessment pending — deterministic facts above.',
      '',
      '—',
      'Greyline Monitor SOC',
    ];
    const ok = await email.sendMail({ to: company.notifyEmails.join(', '), subject, text: lines.join('\n') });
    if (!ok) return false;
    db.markIncidentNotified(incident.id, stampField);
    db.appendAuditEvent('incident_notified', 'system', { incidentId: incident.id, companyId: incident.companyId, trigger });
    return true;
  } catch (e) {
    console.error('[soc] notify failed:', e);
    return false;
  }
}

module.exports = { maybeNotifyIncident };
