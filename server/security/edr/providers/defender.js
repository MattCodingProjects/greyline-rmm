function s(v) { return typeof v === 'string' ? v : ''; }

const SEV_MAP = { high: 'CRITICAL', medium: 'WARNING', low: 'INFO', informational: 'INFO' };

function mapSeverity(vendorSeverity, category) {
  // Ransomware is CRITICAL whatever the vendor says — coherence with Monitor's
  // canary-based ransomware story.
  if (s(category).toLowerCase() === 'ransomware') return 'CRITICAL';
  // Fail alarming: an unrecognized severity (incl. 'unknown', absent, or a
  // future vendor value) is exactly the case where harmlessness can't be assumed.
  return SEV_MAP[s(vendorSeverity).toLowerCase()] || 'WARNING';
}

function mapStatus(status) {
  // Graph 'new'/'inProgress' → active; only an explicit 'resolved' is resolved
  // (fail alarming: an unknown status is treated as still active).
  return s(status).toLowerCase() === 'resolved' ? 'resolved' : 'active';
}

function extractEvidence(evidence) {
  const out = { deviceName: '', deviceIp: '', user: '' };
  if (!Array.isArray(evidence)) return out;
  for (const ev of evidence) {
    if (!ev || typeof ev !== 'object') continue;
    const t = s(ev['@odata.type']).toLowerCase();
    if (!out.deviceName && t.includes('deviceevidence')) {
      out.deviceName = s(ev.deviceDnsName).toLowerCase();
      const ips = Array.isArray(ev.ipInterfaces) ? ev.ipInterfaces : [];
      out.deviceIp = s(ips.find((ip) => typeof ip === 'string' && ip !== '127.0.0.1' && ip !== '::1') ?? '');
    }
    if (!out.user && t.includes('userevidence')) {
      out.user = s(ev.userAccount?.userPrincipalName).toLowerCase();
    }
  }
  return out;
}

function mapDefenderAlerts(payload) {
  const all = Array.isArray(payload.alerts) ? payload.alerts : [];
  const kept = all.filter((r) => r && s(r.id).trim() !== '');
  // An idless alert has no dedup key — drop it rather than storing an
  // unidentifiable row that would duplicate on every re-upload — but log it so
  // an operator isn't silently under-counted (L10). The count is surfaced on the
  // ingest result/audit event too.
  const dropped = all.length - kept.length;
  if (dropped > 0) console.warn(`[edr:defender] dropped ${dropped} alert(s) with no id`);
  mapDefenderAlerts.lastDropped = dropped;
  return kept
    .map((r) => {
      const category = s(r.category);
      const ev = extractEvidence(r.evidence);
      return {
        externalId: s(r.id),
        title: s(r.title).slice(0, 300),
        category,
        severity: mapSeverity(r.severity, category),
        vendorSeverity: s(r.severity),
        status: mapStatus(r.status),
        deviceName: ev.deviceName,
        deviceIp: ev.deviceIp,
        user: ev.user,
        detectedAt: Number.isNaN(Date.parse(s(r.createdDateTime))) ? Date.now() : Date.parse(s(r.createdDateTime)),
        provider: 'defender',
      };
    });
}

// Candidate for AI triage: active and at least WARNING. INFO and
// Defender-resolved alerts are logged untriaged to bound LLM cost.
function isTriageCandidate(alert) {
  return alert.status === 'active' && (alert.severity === 'CRITICAL' || alert.severity === 'WARNING');
}

module.exports = { mapDefenderAlerts, isTriageCandidate };
