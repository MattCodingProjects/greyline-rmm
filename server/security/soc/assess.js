// Async, debounced, degrade-safe incident assessment. LLM failure or garbage
// output → assessmentState 'failed' (UI shows deterministic facts + "needs
// human review"); nothing is ever hidden and ingest is never blocked.
const { callLlm, extractJsonObject, clampConfidence } = require('../llm.js');
const { buildAssessmentMessages } = require('./assessPrompt.js');
const { hydrateSignalRefs } = require('./hydrate.js');
const { emitIncident } = require('./emit.js');

const defaultAssessDeps = {
  llm: callLlm,
  model: process.env.LLM_MODEL || 'unknown',
  get db() { return require('../../db.js'); },
  delayMs: 10_000,
};

const _timers = new Map();   // incidentId -> timeout
const _running = new Set();  // incidentIds with an in-flight run
const _rerun = new Set();    // incidentIds queued again while running

// Global concurrency cap on outbound assessment LLM calls (M12). Without it a
// burst that opens N incidents (a large scan, an email/EDR flood) fires N
// simultaneous requests, exhausting provider rate limits and collaterally
// failing other tenants' assessments. Mirrors the ingest paths' TRIAGE_CONCURRENCY.
const MAX_CONCURRENT_ASSESSMENTS = 4;
let _active = 0;
const _waiters = [];
function _acquireSlot() {
  if (_active < MAX_CONCURRENT_ASSESSMENTS) { _active++; return Promise.resolve(); }
  return new Promise((resolve) => _waiters.push(resolve));
}
function _releaseSlot() {
  const next = _waiters.shift();
  if (next) { next(); return; } // hand the slot straight to the next waiter
  _active = Math.max(0, _active - 1);
}

function queueAssessment(incidentId, deps = defaultAssessDeps) {
  if (_running.has(incidentId)) { _rerun.add(incidentId); return; }
  const existing = _timers.get(incidentId);
  if (existing) clearTimeout(existing);
  const t = setTimeout(() => {
    _timers.delete(incidentId);
    _run(incidentId, deps).catch((e) => console.error('[soc] assess failed:', e));
  }, deps.delayMs);
  if (typeof t.unref === 'function') t.unref();
  _timers.set(incidentId, t);
}

async function _run(incidentId, deps) {
  const db = deps.db;
  const incident = db.getIncidentById(incidentId);
  if (!incident) return;
  _running.add(incidentId);
  const refCountAtStart = incident.signalRefs.length;
  try {
    const signals = hydrateSignalRefs(incident, db);
    const companyName = db.getCompany?.(incident.companyId)?.name;
    let text;
    await _acquireSlot();
    try { text = await deps.llm(buildAssessmentMessages(incident, signals, companyName)); }
    catch { db.updateIncidentAssessment(incidentId, { state: 'failed' }); return; }
    finally { _releaseSlot(); }
    const parsed = _parse(text);
    if (!parsed) { db.updateIncidentAssessment(incidentId, { state: 'failed' }); return; }
    // The deterministic buildTitle() stays authoritative; the LLM-suggested title
    // is stored as advisory only, never as the incident/notification title (L8) —
    // attacker free-text in signals must not steer the client-facing title.
    db.updateIncidentAssessment(incidentId, {
      state: 'done',
      assessment: { summary: parsed.summary, recommendedAction: parsed.recommendedAction, confidence: parsed.confidence, model: deps.model, assessedAt: Date.now(), suggestedTitle: parsed.title || null },
    });
    db.appendAuditEvent('incident_assessed', 'system', { incidentId, companyId: incident.companyId, confidence: parsed.confidence, model: deps.model });
  } finally {
    _running.delete(incidentId);
    const after = db.getIncidentById(incidentId);
    if (after) emitIncident('incident_updated', after.companyId, db._incidentToApi(after));
    const grewMidRun = after && after.signalRefs.length > refCountAtStart;
    if (_rerun.delete(incidentId) || grewMidRun) queueAssessment(incidentId, deps);
  }
}

function _parse(text) {
  const p = extractJsonObject(text);
  if (!p) return null;
  if (typeof p.summary !== 'string' || !p.summary || typeof p.recommendedAction !== 'string' || !p.recommendedAction) return null;
  return {
    summary: p.summary.slice(0, 2000),
    recommendedAction: p.recommendedAction.slice(0, 500),
    title: typeof p.title === 'string' && p.title ? p.title.slice(0, 200) : null,
    confidence: clampConfidence(p.confidence),
  };
}

// On boot, re-queue incidents left in assessmentState 'pending' by a restart
// during the debounce/run window — otherwise they never reach 'done'/'failed'
// (M13). Called once from index.js after the store is loaded.
function resumePendingAssessments(deps = defaultAssessDeps) {
  const db = deps.db;
  const ids = typeof db.listPendingAssessmentIncidents === 'function' ? db.listPendingAssessmentIncidents() : [];
  for (const id of ids) queueAssessment(id, deps);
  return ids.length;
}

function _resetForTests() {
  for (const t of _timers.values()) clearTimeout(t);
  _timers.clear(); _running.clear(); _rerun.clear();
  _active = 0; _waiters.length = 0;
}

module.exports = { queueAssessment, resumePendingAssessments, defaultAssessDeps, _resetForTests };
