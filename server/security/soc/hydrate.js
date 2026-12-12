// Resolve an incident's signalRefs into display shapes. Shared by the detail
// route and the assessment prompt so both describe signals identically. Titles
// come from the shared signalTitle formatter — the same one correlate uses for
// incident titles.
const { signalTitle } = require('./signalTitle.js');

function _one(ref, incident, db) {
  const base = { kind: ref.kind, refId: ref.refId, addedAt: ref.addedAt };
  if (ref.kind === 'endpoint_alert') {
    const a = db.getAlertById(ref.refId);
    if (!a) return { ...base, missing: true, title: 'Signal no longer available' };
    return {
      ...base, missing: false, severity: a.severity,
      title: signalTitle(ref.kind, a, db),
      detail: a.detail || '', occurredAt: a.timestamp, link: `/alerts/${a.id}`,
    };
  }
  if (ref.kind === 'email_threat') {
    const e = db.getEmailEventById(ref.refId);
    if (!e) return { ...base, missing: true, title: 'Signal no longer available' };
    return {
      ...base, missing: false, severity: e.severity,
      title: signalTitle(ref.kind, e, db),
      detail: `From ${e.sender}: ${e.subject}`, occurredAt: e.detectedAt,
      link: `/security/email/digest/${incident.companyId}`,
    };
  }
  if (ref.kind === 'vuln_finding') {
    const f = db.securityFindingById(ref.refId);
    if (!f) return { ...base, missing: true, title: 'Signal no longer available' };
    return {
      ...base, missing: false, severity: f.severity, title: signalTitle(ref.kind, f, db),
      detail: f.message || '', occurredAt: f.lastSeenAt || f.createdAt,
      link: `/security/scans/${f.scanId}`,
    };
  }
  if (ref.kind === 'edr_alert') {
    const a = db.getEdrAlertById(ref.refId);
    if (!a) return { ...base, missing: true, title: 'Signal no longer available' };
    return {
      ...base, missing: false, severity: a.severity,
      title: signalTitle(ref.kind, a, db),
      detail: [a.category, a.user ? `user ${a.user}` : ''].filter(Boolean).join(' · '),
      occurredAt: a.detectedAt, link: `/customers/${incident.companyId}`,
    };
  }
  return { ...base, missing: true, title: 'Unknown signal kind' };
}

function hydrateSignalRefs(incident, db) {
  return [...incident.signalRefs].sort((a, b) => a.addedAt - b.addedAt).map((r) => _one(r, incident, db));
}

module.exports = { hydrateSignalRefs };
