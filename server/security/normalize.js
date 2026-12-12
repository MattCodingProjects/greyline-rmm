const { parseAuditReport } = require('./auditSchema.js');
const { fingerprint, extractCve, extractCvss, deriveTitle } = require('./fingerprint.js');

function normalizeAuditReport(raw) {
  const report = parseAuditReport(raw);
  // Dedupe by fingerprint (L4): two findings that hash identically (e.g. two
  // org-level notes with a null device_ip and the same category+message) are
  // indistinguishable downstream, so collapse them to one row — otherwise the
  // stored rows disagree with newCount (= distinct fingerprints) on the report.
  const seen = new Set();
  const findings = [];
  for (const f of report.flags) {
    const deviceIp = f.device_ip ?? null;
    const fp = fingerprint(deviceIp, f.category, f.message);
    if (seen.has(fp)) continue;
    seen.add(fp);
    findings.push({
      fingerprint: fp,
      severity: f.severity,
      category: f.category,
      deviceIp,
      title: deriveTitle(f.message),
      message: f.message,
      recommendation: f.recommendation,
      cveId: extractCve(f.message),
      cvss: extractCvss(f.recommendation),
    });
  }
  return {
    scannedAt: Date.parse(report.client.audit_date), // epoch ms
    source: 'audit_tool',
    toolVersion: report.scan_metadata.tool_version ?? null,
    company: report.client.company_name,
    riskScore: report.summary.risk_score,
    riskLevel: report.summary.risk_level,
    deviceCount: report.summary.total_devices,
    rawSummary: report.summary,
    findings,
  };
}

module.exports = { normalizeAuditReport };
