const { normalizeAuditReport } = require('./normalize.js');
const { diffFindings } = require('./diff.js');
const { triageFinding, defaultTriageDeps } = require('./triage.js');
const { recordSignal } = require('./soc/correlate.js');
const { mapWithConcurrency, serializePerKey } = require('./concurrency.js');

const TRIAGE_CONCURRENCY = 5;

async function _ingestAuditReport({ raw, companyId, actor, db }, deps = {}) {
  const triageDeps = deps.triageDeps ?? defaultTriageDeps;
  const scan = normalizeAuditReport(raw);

  const previous = db.getLatestScanFindings(companyId);
  const diff = diffFindings(previous, scan.findings);

  const SEV_RANK = { INFO: 0, WARNING: 1, CRITICAL: 2 };
  const items = scan.findings.map((f) => {
    const carried = diff.carried.get(f.fingerprint);
    const isNew = diff.newFingerprints.has(f.fingerprint);
    // A carried finding must not silently keep its stale human status when the
    // risk changed: reopen + re-triage it (and feed the SOC brain) if it JUMPED
    // severity (e.g. WARNING->CRITICAL, same banner/device -> same fingerprint)
    // or was marked 'resolved' yet is STILL detected in this scan (M11).
    const reopened = !isNew && !!carried && (
      (SEV_RANK[f.severity] ?? 0) > (SEV_RANK[carried.severity] ?? 0) || carried.status === 'resolved'
    );
    return { f, isNew, carried, reopened };
  });

  // NEW and REOPENED findings are triaged; other carried findings keep their prior
  // human-managed status. Bounded concurrency so a large batch can't fire unbounded LLM calls.
  const toTriage = items.filter((i) => i.isNew || i.reopened);
  const triageResults = await mapWithConcurrency(toTriage, TRIAGE_CONCURRENCY, (it) => triageFinding(it.f, triageDeps));
  const triageByFp = new Map(toTriage.map((it, j) => [it.f.fingerprint, triageResults[j]]));

  const reopenedFps = new Set(items.filter((i) => i.reopened).map((i) => i.f.fingerprint));

  const persistFindings = items.map(({ f, isNew, carried, reopened }) => {
    const triage = (isNew || reopened) ? triageByFp.get(f.fingerprint) ?? null : null;
    // Auto-ignore only for INFO: finding messages come from scanned banners / uploaded JSON
    // (semi-attacker-controlled) fed to the LLM, so a crafted banner must not suppress WARNING/CRITICAL.
    // A reopened finding is forced back to 'open' regardless of its prior status.
    const status = reopened
      ? 'open'
      : carried
        ? carried.status
        : triage?.action === 'ignore' && f.severity === 'INFO' ? 'ignored' : 'open';
    return { ...f, status, isNew, firstSeenAt: carried?.firstSeenAt ?? scan.scannedAt, lastSeenAt: scan.scannedAt, triage };
  });

  const newCount = diff.newFingerprints.size;
  const resolvedCount = diff.resolvedFingerprints.length;

  const { id, findings: stored } = db.createSecurityScanWithFindings({ companyId, scan, findings: persistFindings, newCount, resolvedCount });

  // Feed the SOC brain: NEW findings, plus REOPENED ones (severity-escalated or
  // regressed-resolved). recordSignal gates on isNew, so pass isNew:true for the
  // reopened signal only — the stored row keeps its real isNew flag. Never throws.
  // Severity-first so the highest-severity finding opens (and titles) an
  // incident when several share a correlation key.
  const orderedForSoc = [...stored].sort((a, b) => (SEV_RANK[b.severity] ?? 0) - (SEV_RANK[a.severity] ?? 0));
  for (const f of orderedForSoc) {
    if (!(f.isNew || reopenedFps.has(f.fingerprint))) continue;
    recordSignal({ kind: 'vuln_finding', record: { ...f, companyId, scanId: id, isNew: true }, db }, deps.socDeps);
  }

  db.appendAuditEvent('security_scan_ingested', actor || 'system', {
    scanId: id, companyId, total: scan.findings.length, newCount, resolvedCount, riskLevel: scan.riskLevel,
  });

  return { scanId: id, total: scan.findings.length, newCount, resolvedCount };
}

const companyIngestChains = new Map(); // companyId -> Promise, serializes ingests per company

async function ingestAuditReport(input, deps = {}) {
  return serializePerKey(companyIngestChains, input.companyId, () => _ingestAuditReport(input, deps));
}

module.exports = { ingestAuditReport };
