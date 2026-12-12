// Deterministic correlation engine: groups security signals into company-scoped
// incidents by hard keys. recordSignal NEVER throws — the source signal's write
// has already succeeded and must not be disturbed by a correlation failure.
const { emitIncident } = require('./emit.js');
const { signalTitle } = require('./signalTitle.js');

const ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

function extractKeys(kind, record, db) {
  if (kind === 'endpoint_alert') {
    return record.client_id ? [`client:${record.client_id}`] : [];
  }
  if (kind === 'email_threat') {
    return record.recipient ? [`user:${String(record.recipient).toLowerCase()}`] : [];
  }
  if (kind === 'vuln_finding') {
    const keys = [];
    if (record.deviceIp) {
      keys.push(`ip:${record.deviceIp}`);
      const client = db.findClientByIpAndCompany(record.companyId, record.deviceIp);
      if (client) keys.push(`client:${client.id}`);
    }
    return keys;
  }
  if (kind === 'edr_alert') {
    const keys = [];
    if (record.user) keys.push(`user:${String(record.user).toLowerCase()}`);
    if (record.deviceIp) {
      keys.push(`ip:${record.deviceIp}`);
      // IP-only client match: Monitor clients have no hostname field, and
      // matching Defender's deviceDnsName against the friendly client.name
      // would be unreliable. Company-scoped — never a cross-tenant key.
      const client = db.findClientByIpAndCompany(record.companyId, record.deviceIp);
      if (client) keys.push(`client:${client.id}`);
    }
    return keys;
  }
  return [];
}

function signalSeverity(record) {
  const s = record.severity;
  return s === 'CRITICAL' || s === 'WARNING' || s === 'INFO' ? s : 'INFO';
}

function isOpeningSignal(kind, record) {
  if (kind === 'endpoint_alert') {
    return record.severity === 'CRITICAL' || record.severity === 'WARNING';
  }
  if (kind === 'email_threat') {
    // The floor: a threat that reached an inbox always opens, whatever triage said.
    return record.triageClass === 'escalate' || record.action === 'delivered';
  }
  if (kind === 'vuln_finding') {
    return record.isNew === true && (record.severity === 'CRITICAL' || record.triageAction === 'escalate');
  }
  if (kind === 'edr_alert') {
    // Defender-resolved alerts are inert. Active ones open on DERIVED severity
    // (CRITICAL or WARNING) — a deterministic floor mirroring endpoint_alert —
    // OR an escalate triage verdict. Severity is computed by the fail-alarming
    // mapper, never by the LLM, so neither a degraded LLM seam nor an
    // attacker-authored alert title can suppress an active WARNING alert.
    return record.status === 'active'
      && (record.severity === 'CRITICAL' || record.severity === 'WARNING' || record.triageClass === 'escalate');
  }
  return false;
}

// Incident titles come from the shared per-kind formatter so the incident and
// its hydrated signal rows always read identically.
const buildTitle = signalTitle;

function _signalAt(kind, record) {
  const t = (kind === 'email_threat' || kind === 'edr_alert') ? record.detectedAt : record.timestamp;
  return typeof t === 'number' ? t : Date.now();
}

function _resolveCompanyId(kind, record, db) {
  if (kind === 'endpoint_alert') return db.getClient(record.client_id)?.companyId || null;
  return record.companyId || null;
}

// Re-rank an incident whose already-attached signal was upgraded by a later
// vendor export. Resolved incidents are never touched: an operator closed them,
// and a vendor status field must not reopen or re-rank that decision. A raise
// that doesn't outrank the incident returns null — the historical no-op.
function _raiseLinkedIncident(linked, kind, record, companyId, db, d) {
  if (linked.status === 'resolved') return null;
  const raised = db.raiseIncidentSeverity(linked.id, signalSeverity(record));
  if (!raised) return null;
  const { incident, escalatedToCritical } = raised;
  db.appendAuditEvent('incident_severity_raised', 'system', { incidentId: incident.id, companyId, kind, refId: record.id, severity: incident.severity });
  emitIncident('incident_updated', companyId, { ...db._incidentToApi(incident), companyName: db.getCompany(companyId)?.name ?? companyId });
  if (escalatedToCritical) d.notify(incident, db, 'escalated');
  d.queueAssessment(incident.id);
  return { incidentId: incident.id, created: false, escalated: true };
}

function recordSignal({ kind, record, db }, deps = {}) {
  try {
    // Deps are injectable for tests; defaults are lazy per-key so a real require
    // failure (e.g. assess.js/notify.js not yet created) propagates to the
    // catch below instead of being silently swallowed.
    const d = {
      queueAssessment: deps.queueAssessment ?? ((id) => require('./assess.js').queueAssessment(id)),
      notify: deps.notify ?? ((inc, dbArg, trigger) => require('./notify.js').maybeNotifyIncident(inc, dbArg, trigger)),
      now: deps.now ?? Date.now,
    };
    if (!record || record.id == null) throw new Error('recordSignal: record with id required');

    if (kind === 'vuln_finding' && record.isNew !== true) return null; // carried-forward never enters
    const companyId = _resolveCompanyId(kind, record, db);
    if (!companyId) return null;
    // Already attached. No longer an unconditional no-op: a re-synced signal
    // whose severity has RISEN must re-rank its incident. Everything else —
    // same or lower severity, a resolved incident — stays the no-op it was.
    const linked = db.findIncidentBySignalRef(kind, record.id);
    if (linked) return _raiseLinkedIncident(linked, kind, record, companyId, db, d);

    const keys = extractKeys(kind, record, db);
    const severity = signalSeverity(record);
    const signalAt = _signalAt(kind, record);
    const signalRef = { kind, refId: record.id };

    const active = keys.length
      ? db.findActiveIncidentByKeys(companyId, keys, d.now() - ACTIVE_WINDOW_MS)
      : null;

    if (active) {
      const { incident, escalatedToCritical } = db.attachSignalToIncident(active.id, { signalRef, severity, keys, signalAt });
      db.appendAuditEvent('incident_signal_added', 'system', { incidentId: incident.id, companyId, kind, refId: record.id, severity: incident.severity });
      emitIncident('incident_updated', companyId, { ...db._incidentToApi(incident), companyName: db.getCompany(companyId)?.name ?? companyId });
      if (escalatedToCritical) d.notify(incident, db, 'escalated');
      d.queueAssessment(incident.id);
      return { incidentId: incident.id, created: false };
    }

    if (!isOpeningSignal(kind, record)) return null;

    const related = keys.length ? db.findRecentResolvedIncidentByKeys(companyId, keys) : null;
    const incident = db.createIncident({
      companyId, severity, title: buildTitle(kind, record, db),
      signalRef, correlationKeys: keys, signalAt,
      relatedIncidentId: related?.id ?? null,
    });
    db.appendAuditEvent('incident_opened', 'system', { incidentId: incident.id, companyId, kind, refId: record.id, severity });
    emitIncident('incident_new', companyId, { ...db._incidentToApi(incident), companyName: db.getCompany(companyId)?.name ?? companyId });
    d.notify(incident, db, 'opened');
    d.queueAssessment(incident.id);
    return { incidentId: incident.id, created: true };
  } catch (e) {
    try { db.appendAuditEvent('incident_error', 'system', { kind, error: String(e?.message || e).slice(0, 300) }); } catch {}
    console.error('[soc] recordSignal failed:', e);
    return null;
  }
}

module.exports = { recordSignal, extractKeys, isOpeningSignal, signalSeverity, buildTitle, ACTIVE_WINDOW_MS };
