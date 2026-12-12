const { stripEmDashes } = require('../reportText.js');

function buildEmailDigest(companyId, days, db, companyName) {
  const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const stats = db.getEmailEventStats(companyId, sinceMs);
  const notable = db.listNotableEmailEvents(companyId, { sinceMs })
    .map((e) => ({
      externalId: e.externalId, type: e.type, severity: e.severity, sender: e.sender,
      recipient: e.recipient, subject: e.subject, action: e.action, detectedAt: e.detectedAt,
      triageClass: e.triageClass, triageReason: stripEmDashes(e.triageReason), reviewed: e.reviewed,
    }));
  return { company: companyName, periodDays: days, stats, notable };
}

module.exports = { buildEmailDigest };
