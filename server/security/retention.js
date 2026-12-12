// Retention/pruning engine for the cybersec store collections. Pure with
// respect to its inputs: it takes the store object, a `now` epoch-ms, and a
// config, mutates the store's arrays in place, and returns per-collection
// deletion counts. It never calls Date.now() or save(), and it NEVER touches
// the audit chain / anchors / checkpoints (those have their own evidence-grade
// retention). See docs/superpowers/specs/2026-07-24-retention-pruning-design.md.
const DAY_MS = 24 * 60 * 60 * 1000;

function _int(raw, def, floor) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return def;
  return Math.max(floor, n);
}

function loadRetentionConfig(env = process.env) {
  return {
    threatDays: _int(env.RETENTION_THREAT_DAYS, 365, 1),
    scanDays: _int(env.RETENTION_SCAN_DAYS, 365, 1),
    sessionDays: _int(env.RETENTION_SESSION_DAYS, 395, 1),
    incidentDays: _int(env.RETENTION_INCIDENT_DAYS, 365, 1),
    scansPerCompany: _int(env.RETENTION_SCANS_PER_COMPANY, 60, 1),
    packsPerCompany: _int(env.RETENTION_PACKS_PER_COMPANY, 12, 1),
    maxEvents: _int(env.RETENTION_MAX_EVENTS, 100000, 1000),
  };
}

// Signal ids that must never be pruned: everything referenced by a non-resolved
// (open/acknowledged) incident, grouped by signal kind.
function _protectedRefs(incidents = []) {
  const p = { email_threat: new Set(), edr_alert: new Set(), vuln_finding: new Set() };
  for (const inc of incidents) {
    if (inc.status === 'resolved') continue;
    for (const ref of inc.signalRefs || []) {
      if (p[ref.kind]) p[ref.kind].add(ref.refId);
    }
  }
  return p;
}

function pruneExpired(store, now, config) {
  const counts = {
    emailThreatEvents: 0, edrAlertEvents: 0, securityScans: 0,
    securityFindings: 0, trainingPacks: 0, trainingSessions: 0, incidents: 0,
  };
  const protectedRefs = _protectedRefs(store.incidents);

  // --- email + EDR: time window, protecting open-incident signals ---
  const threatCutoff = now - config.threatDays * DAY_MS;
  for (const [coll, kind] of [['emailThreatEvents', 'email_threat'], ['edrAlertEvents', 'edr_alert']]) {
    const arr = store[coll] || [];
    const keep = arr.filter((r) => r.detectedAt >= threatCutoff || protectedRefs[kind].has(r.id));
    counts[coll] = arr.length - keep.length;
    store[coll] = keep;
  }

  // --- event count-cap backstop (oldest-first by detectedAt; protected kept) ---
  for (const [coll, kind] of [['emailThreatEvents', 'email_threat'], ['edrAlertEvents', 'edr_alert']]) {
    const arr = store[coll] || [];
    if (arr.length <= config.maxEvents) continue;
    const overflow = arr.length - config.maxEvents;
    const oldestFirst = [...arr].sort((a, b) => a.detectedAt - b.detectedAt);
    const toDelete = new Set();
    for (const r of oldestFirst) {
      if (toDelete.size >= overflow) break;
      if (protectedRefs[kind].has(r.id)) continue; // protected records are never dropped
      toDelete.add(r.id);
    }
    if (toDelete.size < overflow) {
      console.warn(`[retention] ${coll} over cap (${arr.length}/${config.maxEvents}) but protected records block further pruning`);
    }
    const keep = arr.filter((r) => !toDelete.has(r.id));
    counts[coll] += arr.length - keep.length;
    store[coll] = keep;
  }

  // --- scans + findings ---
  const scans = store.securityScans || [];
  const findings = store.securityFindings || [];
  const scanCutoff = now - config.scanDays * DAY_MS;

  // Latest scan per company is always kept (compliance evidence).
  const latestByCompany = new Map();
  for (const s of scans) {
    const cur = latestByCompany.get(s.companyId);
    if (!cur || s.scannedAt > cur.scannedAt) latestByCompany.set(s.companyId, s);
  }
  const keepScanIds = new Set([...latestByCompany.values()].map((s) => s.id));

  // Newest N in-window scans per company.
  const byCompany = new Map();
  for (const s of scans) {
    if (!byCompany.has(s.companyId)) byCompany.set(s.companyId, []);
    byCompany.get(s.companyId).push(s);
  }
  for (const list of byCompany.values()) {
    list.filter((s) => s.scannedAt >= scanCutoff)
      .sort((a, b) => b.scannedAt - a.scannedAt)
      .slice(0, config.scansPerCompany)
      .forEach((s) => keepScanIds.add(s.id));
  }

  // Protect any scan owning a finding referenced by a non-resolved incident.
  for (const f of findings) {
    if (protectedRefs.vuln_finding.has(f.id)) keepScanIds.add(f.scanId);
  }

  const keptScans = scans.filter((s) => keepScanIds.has(s.id));
  counts.securityScans = scans.length - keptScans.length;
  store.securityScans = keptScans;

  const keptFindings = findings.filter((f) => keepScanIds.has(f.scanId));
  counts.securityFindings = findings.length - keptFindings.length;
  store.securityFindings = keptFindings;

  // --- training sessions (window) ---
  const sessions = store.trainingSessions || [];
  const sessionCutoff = now - config.sessionDays * DAY_MS;
  const keptSessions = sessions.filter((s) => s.deliveredAt >= sessionCutoff);
  counts.trainingSessions = sessions.length - keptSessions.length;
  store.trainingSessions = keptSessions;

  // --- training packs (newest N per company) ---
  const packs = store.trainingPacks || [];
  const packsByCompany = new Map();
  for (const p of packs) {
    if (!packsByCompany.has(p.companyId)) packsByCompany.set(p.companyId, []);
    packsByCompany.get(p.companyId).push(p);
  }
  const keepPackIds = new Set();
  for (const list of packsByCompany.values()) {
    list.sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, config.packsPerCompany)
      .forEach((p) => keepPackIds.add(p.id));
  }
  const keptPacks = packs.filter((p) => keepPackIds.has(p.id));
  counts.trainingPacks = packs.length - keptPacks.length;
  store.trainingPacks = keptPacks;

  // --- resolved incidents (age); open/acknowledged never pruned ---
  const incidents = store.incidents || [];
  const incidentCutoff = now - config.incidentDays * DAY_MS;
  const keptIncidents = incidents.filter(
    (i) => !(i.status === 'resolved' && i.createdAt < incidentCutoff),
  );
  counts.incidents = incidents.length - keptIncidents.length;
  store.incidents = keptIncidents;

  return counts;
}

module.exports = { loadRetentionConfig, pruneExpired, _protectedRefs, DAY_MS };
