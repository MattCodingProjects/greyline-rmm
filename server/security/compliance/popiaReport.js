const { loadRetentionConfig } = require('../retention.js');

// Word-boundary on `ftp` so it doesn't match "vsFTPd" (a vuln finding, not an exposure).
const EXPOSURE_RE = /rdp|smb|\bshare\b|exposed|anonymous|telnet|vnc|open port|netbios|\bftp\b/i;

const STALE_MS = 90 * 24 * 60 * 60 * 1000;
function scanDate(scan) { return new Date(scan.scannedAt).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' }); }
function scanStale(scan) { return Date.now() - scan.scannedAt > STALE_MS; }

function autoVulnControl(scan) {
  const base = { area: 'Vulnerability & patch management', popiaBasis: 'S19: prevent damage / unlawful access', source: 'auto' };
  if (!scan) return { ...base, status: 'gap', evidence: 'No vulnerability assessment on record.', recommendation: 'Run an environment scan to establish a baseline.' };
  const crit = scan.findings.filter((f) => f.severity === 'CRITICAL').length;
  const warn = scan.findings.filter((f) => f.severity === 'WARNING').length;
  if (crit > 0) return { ...base, status: 'gap', evidence: `${crit} critical, ${warn} warning findings (risk ${scan.riskLevel}), assessed ${scanDate(scan)}.`, recommendation: 'Remediate critical findings; several map directly to POPIA access/integrity risk.' };
  if (scanStale(scan)) return { ...base, status: 'partial', evidence: `Last assessment ${scanDate(scan)} is over 90 days old.`, recommendation: 'Re-scan to confirm current posture.' };
  if (warn > 0) return { ...base, status: 'partial', evidence: `No criticals; ${warn} warning findings (risk ${scan.riskLevel}), assessed ${scanDate(scan)}.`, recommendation: 'Clear outstanding warnings to reach a met posture.' };
  return { ...base, status: 'met', evidence: `Clean scan on ${scanDate(scan)} (risk ${scan.riskLevel}).`, recommendation: 'Maintain regular scanning.' };
}

function autoAccessControl(scan) {
  const base = { area: 'Access control & network exposure', popiaBasis: 'S19: restrict access', source: 'auto' };
  if (!scan) return { ...base, status: 'gap', evidence: 'No assessment on record.', recommendation: 'Scan to identify exposed services.' };
  const exposures = scan.findings.filter((f) => EXPOSURE_RE.test(`${f.title} ${f.message}`));
  const critEx = exposures.filter((f) => f.severity === 'CRITICAL').length;
  if (critEx > 0) return { ...base, status: 'gap', evidence: `${exposures.length} exposure findings, ${critEx} critical, assessed ${scanDate(scan)}.`, recommendation: 'Close or restrict exposed services (RDP/SMB/shares) to trusted networks.' };
  if (exposures.length > 0) return { ...base, status: 'partial', evidence: `${exposures.length} exposure findings (none critical), assessed ${scanDate(scan)}.`, recommendation: 'Harden or restrict the remaining exposed services.' };
  if (scanStale(scan)) return { ...base, status: 'partial', evidence: `No remote-access/file-sharing exposure findings (RDP, SMB, FTP, Telnet, VNC) in the latest scan, but the last assessment (${scanDate(scan)}) is over 90 days old.`, recommendation: 'Re-scan to confirm current posture.' };
  return { ...base, status: 'met', evidence: `No remote-access/file-sharing exposure findings (RDP, SMB, FTP, Telnet, VNC) in the latest scan (assessed ${scanDate(scan)}).`, recommendation: 'Maintain network segmentation.' };
}

function autoEmailControl(stats) {
  const base = { area: 'Email security & anti-phishing', popiaBasis: 'S19: prevent unauthorised access to PI', source: 'auto' };
  if (!stats || stats.total === 0) return { ...base, status: 'gap', evidence: 'Email security not yet integrated for this client.', recommendation: 'Integrate the client mail platform to monitor email threats.' };
  if (stats.delivered > 0) return { ...base, status: 'partial', evidence: `${stats.blocked} blocked, ${stats.quarantined} quarantined, ${stats.delivered} reached an inbox (last 30 days).`, recommendation: 'Review delivered threats; tune filtering to drive delivered-to-inbox toward zero.' };
  return { ...base, status: 'met', evidence: `${stats.blocked} blocked, ${stats.quarantined} quarantined, 0 reached an inbox (last 30 days).`, recommendation: 'Maintain filtering and user reporting.' };
}

function autoEndpointControl(deviceCount, activeDeviceCount) {
  const base = { area: 'Endpoint protection & monitoring', popiaBasis: 'S19: safeguard integrity', source: 'auto' };
  if (deviceCount === 0) return { ...base, status: 'gap', evidence: 'No devices under monitoring for this client.', recommendation: 'Deploy the monitoring agent to client endpoints.' };
  // A device that was enrolled once but hasn't reported recently is NOT current
  // monitoring — never let a stale/offline agent read as 'met' (the scan-staleness precedent).
  if (activeDeviceCount === 0) return { ...base, status: 'partial', evidence: `${deviceCount} device(s) enrolled but none have reported in the last 7 days. Monitoring may be offline or stale.`, recommendation: 'Restore agent connectivity so enrolled endpoints report in.' };
  return { ...base, status: 'met', evidence: `${activeDeviceCount} of ${deviceCount} enrolled device(s) reporting within the last 7 days; coverage against the full endpoint inventory is not independently verified.`, recommendation: 'Keep all endpoints enrolled and reporting.' };
}

function attestedControl(area, popiaBasis, value, metRec, gapRec) {
  return value
    ? { area, popiaBasis, source: 'attested', status: 'met', evidence: 'Confirmed by Greyline (operator attestation).', recommendation: metRec }
    : { area, popiaBasis, source: 'attested', status: 'gap', evidence: 'Not confirmed. Attest once in place.', recommendation: gapRec };
}

const TRAINING_FRESH_MS = 365 * 24 * 60 * 60 * 1000;
function sessionDate(s) { return new Date(s.deliveredAt).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' }); }

// Evidence beats attestation: a recorded delivery is dated proof; a stale one
// can never read as current (the scan-staleness precedent).
function awarenessControl(att, latestSession) {
  const base = { area: 'Security-awareness training', popiaBasis: 'S19: organisational measures', source: 'auto' };
  if (latestSession) {
    // Defensive shape-check so a malformed record degrades rather than 500ing the report.
    const topics = Array.isArray(latestSession.topics) ? latestSession.topics : [];
    const audience = Number(latestSession.audienceCount);
    const fresh = Date.now() - latestSession.deliveredAt <= TRAINING_FRESH_MS;
    if (fresh) {
      // A session is only dated evidence of training if someone actually attended
      // and topics were covered — a 0-attendee/empty record cannot read as 'met'.
      if (audience > 0 && topics.length > 0) {
        return { ...base, status: 'met', evidence: `Training delivered ${sessionDate(latestSession)}: ${topics.join(', ')} (${audience} attendees).`, recommendation: 'Refresh training within 12 months of the last session.' };
      }
      return { ...base, status: 'partial', evidence: `A training session is recorded for ${sessionDate(latestSession)} but is incomplete (${audience > 0 ? audience : 0} attendees, ${topics.length} topics), which is not sufficient evidence of delivery.`, recommendation: 'Record the session with its attendee count and topics covered.' };
    }
    return { ...base, status: 'partial', evidence: `Training last delivered ${sessionDate(latestSession)}, over 12 months ago.`, recommendation: 'Deliver refreshed awareness training and record the session.' };
  }
  return attestedControl('Security-awareness training', 'S19: organisational measures', att.awarenessTraining, 'Refresh training periodically.', 'Run staff security-awareness training and record completion.');
}

// A sweep runs at boot and every 24h, so a week without one means the sweep is
// not running and we cannot claim current enforcement (the staleness precedent).
const RETENTION_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
function runDate(ms) { return new Date(ms).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' }); }

// Data minimisation: holding less data shrinks the S19 risk surface. Framed
// against Section 19 deliberately, because this document is a Section 19
// assessment and because the control covers only the security telemetry
// GREYLINE holds. The client's own record retention is a Section 14 duty that
// stays with the client, and the recommendation says so rather than letting
// the reader infer we discharge it.
function retentionControl(cfg, lastRunAt) {
  const base = { area: 'Data retention & minimisation', popiaBasis: 'S19: minimise retained data', source: 'auto' };
  const rec = 'Keep the retention windows under review. Retention of the client’s own records under Section 14 remains the client’s responsibility.';
  // Deletion is not unconditional, and the report must not imply it is.
  const caveat = 'Records linked to an open incident are kept until it is resolved, and the tamper-evident audit log is retained separately as evidence.';
  const windows = `threat events and vulnerability scans after ${cfg.threatDays} days, training delivery records after ${cfg.sessionDays} days, resolved incidents after ${cfg.incidentDays} days`;
  // Unconfirmed enforcement is stated as configuration, never as active
  // pruning: without a dated run we know the policy, not that it is applied.
  const configured = `Security monitoring data Greyline holds for this client is configured to be pruned automatically: ${windows}.`;
  const enforced = `Security monitoring data Greyline holds for this client is pruned automatically: ${windows}.`;
  const fixRec = 'Confirm the retention sweep is running on the monitoring server. ' + rec;

  if (!lastRunAt) {
    return { ...base, status: 'partial', evidence: `${configured} No automated pruning run has been recorded yet, so current enforcement is unconfirmed.`, recommendation: fixRec };
  }
  if (Date.now() - lastRunAt > RETENTION_FRESH_MS) {
    return { ...base, status: 'partial', evidence: `${configured} The last pruning run (${runDate(lastRunAt)}) was over 7 days ago, so current enforcement is unconfirmed. ${caveat}`, recommendation: fixRec };
  }
  return { ...base, status: 'met', evidence: `${enforced} Last pruning run ${runDate(lastRunAt)}. ${caveat}`, recommendation: rec };
}

function buildPopiaReport(companyId, db, companyName) {
  const scans = db.listSecurityScans(companyId);
  const scan = scans[0] ? db.getSecurityScan(scans[0].id) : null;
  const emailStats = db.getEmailEventStats(companyId, Date.now() - 30 * 24 * 60 * 60 * 1000);
  const companyClients = db.getAllClients().filter((c) => c.companyId === companyId);
  const deviceCount = companyClients.length;
  const ENDPOINT_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
  const activeDeviceCount = companyClients.filter((c) => c.last_seen && Date.now() - c.last_seen <= ENDPOINT_FRESH_MS).length;
  const att = db.getComplianceAttestation(companyId);
  const latestTraining = db.getLatestTrainingSession(companyId);

  const controls = [
    autoVulnControl(scan),
    autoAccessControl(scan),
    autoEmailControl(emailStats),
    autoEndpointControl(deviceCount, activeDeviceCount),
    attestedControl('Backup & recovery', 'S19: prevent loss', att.backupsTested, 'Keep verifying restores regularly.', 'Configure and test backups; record the last restore test.'),
    attestedControl('Encryption', 'S19: confidentiality', att.encryptionAtRest, 'Maintain encryption coverage.', 'Enable encryption at rest for devices holding personal information.'),
    attestedControl('Multi-factor authentication', 'S19: prevent unauthorised access', att.mfaEnforced, 'Keep MFA enforced for all accounts.', 'Enforce MFA on email and remote-access accounts.'),
    awarenessControl(att, latestTraining),
    retentionControl(loadRetentionConfig(), db.getLastRetentionRunAt()),
  ];

  const tally = { met: 0, partial: 0, gap: 0 };
  for (const c of controls) tally[c.status]++;
  const posture = tally.gap > 0 ? 'Needs attention' : tally.partial > 0 ? 'Reasonable' : 'Strong';

  return { company: companyName, generatedAt: Date.now(), posture, tally, controls, attestedBy: att.attestedBy, attestedAt: att.attestedAt };
}

module.exports = { buildPopiaReport };
