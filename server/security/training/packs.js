const DAY_MS = 24 * 60 * 60 * 1000;
const PERIOD_DAYS = 90;

// Copy-on-create: the pack owns its module content outright — library edits
// after creation must never reach a delivered pack.
function snapshotModules(modules) {
  return modules.map((m) => ({
    slug: m.slug, title: m.title, summary: m.summary,
    sections: JSON.parse(JSON.stringify(m.sections)),
  }));
}

// Deterministic counts only — this snapshot is the ONLY source of numbers in
// the printed pack; the LLM contributes narrative and can never alter these.
// No attacker-controlled strings (subjects, senders, usernames) leave here.
function buildSignalSnapshot(companyId, db, now = Date.now()) {
  const since = now - PERIOD_DAYS * DAY_MS;

  const email = db.listEmailEventsRaw(companyId).filter((e) => e.detectedAt >= since);
  const byType = {};
  const emailActions = { delivered: 0, blocked: 0, quarantined: 0 };
  for (const e of email) {
    byType[e.type] = (byType[e.type] || 0) + 1;
    if (emailActions[e.action] !== undefined) emailActions[e.action]++;
  }

  const scans = db.listSecurityScans(companyId);
  const scan = scans[0] ? db.getSecurityScan(scans[0].id) : null;
  const openFindings = scan ? scan.findings.filter((f) => f.status !== 'resolved') : [];
  const bySeverity = { CRITICAL: 0, WARNING: 0, INFO: 0 };
  for (const f of openFindings) if (bySeverity[f.severity] !== undefined) bySeverity[f.severity]++;

  const edr = db.listEdrAlertsRaw(companyId).filter((a) => a.detectedAt >= since);
  const edrBySeverity = {};
  let edrActive = 0;
  for (const a of edr) {
    edrBySeverity[a.severity] = (edrBySeverity[a.severity] || 0) + 1;
    if (a.status === 'active') edrActive++;
  }

  const incidents = db
    .listIncidents({ companyIds: [companyId], statuses: ['open', 'acknowledged', 'resolved'], limit: 1000 })
    .filter((i) => i.createdAt >= since);

  return {
    periodDays: PERIOD_DAYS,
    generatedAt: now,
    emailThreats: {
      total: email.length,
      delivered: emailActions.delivered,
      blocked: emailActions.blocked,
      quarantined: emailActions.quarantined,
      byType,
    },
    // The scan is the single most-recent one of ANY age, so it is NOT bound to
    // the 90-day window like the other feeds. Surface scannedAt + a stale flag so
    // the pack document and the LLM facts can date it honestly rather than
    // implying it falls inside "the last 90 days" (L12).
    vulnFindings: {
      open: openFindings.length, bySeverity,
      scannedAt: scan ? scan.scannedAt : null,
      stale: scan ? (now - scan.scannedAt) > PERIOD_DAYS * DAY_MS : false,
    },
    edrAlerts: { total: edr.length, active: edrActive, bySeverity: edrBySeverity },
    incidents: { opened: incidents.length, critical: incidents.filter((i) => i.severity === 'CRITICAL').length },
  };
}

module.exports = { snapshotModules, buildSignalSnapshot };
