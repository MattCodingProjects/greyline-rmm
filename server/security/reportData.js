function buildReportData(scanId, db) {
  const scan = db.getSecurityScan(scanId);
  if (!scan) return null;
  const counts = { critical: 0, warning: 0, info: 0 };
  for (const f of scan.findings) {
    if (f.severity === 'CRITICAL') counts.critical++;
    else if (f.severity === 'WARNING') counts.warning++;
    else counts.info++;
  }
  return {
    scanId: scan.id, company: scan.company, scannedAt: scan.scannedAt, riskScore: scan.riskScore,
    riskLevel: scan.riskLevel, deviceCount: scan.deviceCount, counts,
    newCount: scan.newCount, resolvedCount: scan.resolvedCount,
    findings: scan.findings.map((f) => ({
      severity: f.severity, category: f.category, deviceIp: f.deviceIp, title: f.title,
      message: f.message, recommendation: f.recommendation, status: f.status, isNew: f.isNew, triageAction: f.triageAction,
    })),
  };
}

module.exports = { buildReportData };
