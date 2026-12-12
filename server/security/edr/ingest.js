const { parseEdrPayload, EdrSchemaError } = require('./schema.js');
const { mapDefenderAlerts, isTriageCandidate } = require('./providers/defender.js');
const { triageEdrAlert, defaultEdrTriageDeps } = require('./triage.js');
const { recordSignal } = require('../soc/correlate.js');
const { mapWithConcurrency, serializePerKey } = require('../concurrency.js');

const TRIAGE_CONCURRENCY = 5;
const PROVIDERS = { defender: mapDefenderAlerts };

// Prompt-injection floor: title/category are attacker-influenced text, so an
// ACTIVE candidate (CRITICAL or WARNING) may never be classified "routine" by
// the LLM. Incident opening no longer depends on this class (correlate.js opens
// active WARNING/CRITICAL deterministically), but the stored class must stay
// honest for the digest/escalated counts. Applied identically on the fresh and
// re-sync paths.
function applyInjectionFloor(alert, triage) {
  if (!triage) return null;
  if (alert.status === 'active' && (alert.severity === 'CRITICAL' || alert.severity === 'WARNING') && triage.class === 'routine') {
    return { ...triage, class: 'notable', reason: triage.reason + ' (floored: active alert cannot be routine)' };
  }
  return triage;
}

async function _ingestEdrAlerts({ rawPayload, companyId, actor, db }, deps = {}) {
  const triageDeps = deps.triageDeps ?? defaultEdrTriageDeps;
  const payload = parseEdrPayload(rawPayload);
  const mapper = PROVIDERS[payload.provider];
  // Schema error (not a plain Error): an unknown provider is a 422-class
  // client mistake, not a server fault.
  if (!mapper) throw new EdrSchemaError(`unknown EDR provider: ${payload.provider}`);
  const alerts = mapper(payload);
  // Idless alerts the mapper had to drop (no dedup key) — surfaced so the
  // operator isn't silently under-counted (L10).
  const droppedNoId = Array.isArray(payload.alerts) ? payload.alerts.length - alerts.length : 0;

  // Dedup by externalId alone: Graph alert ids are unique per alert (no
  // multi-recipient fan-out as with email). An alert re-exported after Defender
  // changed it is NOT dropped: its status/severity/category are re-synced onto
  // the stored row (M8) so 'active'/severity counts don't drift from the vendor.
  const existing = db.listEdrAlertsRaw(companyId); // key-set only — order irrelevant, skip the sort
  const seen = new Set(existing.map((a) => a.externalId));
  const fresh = alerts.filter((a) => !seen.has(a.externalId));
  const reExported = alerts.filter((a) => seen.has(a.externalId));
  // ── Re-synced alerts, in three phases ─────────────────────────────────────
  // Phase 1 (deterministic): apply the vendor's current view to the stored row.
  const changed = [];
  for (const a of reExported) {
    const res = db.updateEdrAlertByExternalId({
      companyId, externalId: a.externalId,
      status: a.status, severity: a.severity, category: a.category, vendorSeverity: a.vendorSeverity,
    });
    if (res) changed.push(res);
  }
  const resynced = changed.length;
  // Strictly the re-activation transition, not every re-sync — this is the one
  // an operator needs to see, because it means a previously-closed alert is live
  // on the endpoint again.
  const reactivated = changed.filter((c) => c.prevStatus === 'resolved' && c.row.status === 'active').length;

  // Phase 2 (triage): only rows that ENTERED candidacy on this re-sync. A row
  // that was already a candidate keeps its verdict, so re-uploading unchanged
  // alerts costs no LLM calls. Runs before phase 3 so isOpeningSignal sees the
  // fresh triage class.
  const entered = changed.filter((c) =>
    !isTriageCandidate({ status: c.prevStatus, severity: c.prevSeverity }) && isTriageCandidate(c.row));
  const enteredTriage = await mapWithConcurrency(entered, TRIAGE_CONCURRENCY, (c) => triageEdrAlert(c.row, triageDeps));
  entered.forEach((c, j) => {
    const triage = applyInjectionFloor(c.row, enteredTriage[j]);
    if (triage) db.setEdrAlertTriage(c.row.id, triage);
  });

  const candidates = fresh.filter(isTriageCandidate);
  const triageResults = await mapWithConcurrency(candidates, TRIAGE_CONCURRENCY, (a) => triageEdrAlert(a, triageDeps));
  const triageByAlert = new Map(candidates.map((a, j) => [a, triageResults[j]]));
  const toStore = fresh.map((a) => ({ ...a, triage: applyInjectionFloor(a, triageByAlert.get(a) ?? null) }));

  const total = toStore.length;
  const active = toStore.filter((a) => a.status === 'active').length;
  const resolvedOnUpload = toStore.filter((a) => a.status === 'resolved').length;
  const escalated = toStore.filter((a) => a.triage?.class === 'escalate').length;

  const { rows } = db.createEdrAlerts({ companyId, alerts: toStore });
  // Feed the SOC brain with ACTIVE stored rows only — a Defender-resolved
  // alert is recorded but inert (never opens or feeds an incident).
  for (const row of rows) {
    if (row.status === 'active') recordSignal({ kind: 'edr_alert', record: row, db }, deps.socDeps);
  }

  // Phase 3 (correlate): a re-activated alert must reach the SOC brain, and an
  // upgraded one must re-rank the incident it is already attached to.
  // recordSignal is idempotent, so a row whose incident is already current is a
  // no-op. Defender-resolved rows stay inert — the incident an operator owns is
  // never closed by a vendor status field.
  for (const c of changed) {
    if (c.row.status === 'active') recordSignal({ kind: 'edr_alert', record: c.row, db }, deps.socDeps);
  }
  db.appendAuditEvent('edr_alerts_ingested', actor || 'system', { companyId, provider: payload.provider, total, escalated, resynced, reactivated, droppedNoId });
  return { total, active, resolvedOnUpload, escalated, resynced, reactivated, droppedNoId };
}

const companyEdrChains = new Map(); // companyId -> Promise, serializes ingests per company

async function ingestEdrAlerts(input, deps = {}) {
  return serializePerKey(companyEdrChains, input.companyId, () => _ingestEdrAlerts(input, deps));
}

module.exports = { ingestEdrAlerts };
