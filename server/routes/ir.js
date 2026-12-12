const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireScope } = require('../middleware/routePolicy.js');
const { canSeeCompany, actorOf } = require('../middleware/scope.js');
const { parseTemplatePayload, IrSchemaError, IrConflictError } = require('../security/ir/schema.js');
const { snapshotTemplate, applyStepUpdate, canComplete } = require('../security/ir/runbook.js');
const { draftNarrative, defaultNarrativeDeps } = require('../security/ir/narrative.js');
const { buildPostIncidentReport } = require('../security/ir/reportData.js');
const { hydrateSignalRefs } = require('../security/soc/hydrate.js');

const POLICY = { access: 'session', role: 'any', mfa: 'required' };
const ADMIN = { access: 'session', role: 'admin', mfa: 'required' };

// Resolve a runbook + enforce company visibility via its incident's company.
function scopedRunbook(req, res) {
  const rb = db.getIrRunbookById(req.params.id);
  if (!rb || !canSeeCompany(req.user, rb.companyId)) { res.status(404).json({ error: 'Runbook not found' }); return null; }
  return rb;
}

function handleIrError(res, e, action) {
  if (e instanceof IrSchemaError) return res.status(422).json({ error: 'invalid_payload', detail: e.message });
  if (e instanceof IrConflictError) return res.status(409).json({ error: 'conflict', detail: e.message });
  // Express 4 does NOT auto-catch async throws; return an explicit 500 rather
  // than crashing the multi-tenant process.
  console.error(`[ir] ${action} failed:`, e);
  return res.status(500).json({ error: `${action}_failed` });
}

// ── Templates (fleet-wide; writes admin-only) ────────────────────────────────

router.get('/templates', requireScope(POLICY), (req, res) => {
  return res.json(db.listIrTemplates().map(db._irTemplateToApi));
});

router.post('/templates', requireScope(ADMIN), (req, res) => {
  try {
    const parsed = parseTemplatePayload(req.body);
    const row = db.createIrTemplate(parsed);
    db.appendAuditEvent('ir_template_created', actorOf(req), { templateId: row.id, name: row.name });
    return res.status(201).json(db._irTemplateToApi(row));
  } catch (e) { return handleIrError(res, e, 'template_create'); }
});

router.patch('/templates/:id', requireScope(ADMIN), (req, res) => {
  try {
    if (!db.getIrTemplateById(req.params.id)) return res.status(404).json({ error: 'Template not found' });
    const parsed = parseTemplatePayload(req.body);
    const row = db.updateIrTemplate(req.params.id, parsed);
    db.appendAuditEvent('ir_template_updated', actorOf(req), { templateId: row.id, name: row.name });
    return res.json(db._irTemplateToApi(row));
  } catch (e) { return handleIrError(res, e, 'template_update'); }
});

router.delete('/templates/:id', requireScope(ADMIN), (req, res) => {
  const result = db.deleteIrTemplate(req.params.id);
  if (result === null) return res.status(404).json({ error: 'Template not found' });
  if (result === 'protected') return res.status(409).json({ error: 'protected', detail: 'default and last-remaining templates cannot be deleted' });
  db.appendAuditEvent('ir_template_deleted', actorOf(req), { templateId: req.params.id, name: result.name });
  return res.json({ deleted: true });
});

router.post('/templates/reset-defaults', requireScope(ADMIN), (req, res) => {
  const rows = db.resetDefaultIrTemplates();
  db.appendAuditEvent('ir_template_reset', actorOf(req), { count: rows.length });
  return res.json(rows.map(db._irTemplateToApi));
});

// ── Runbooks (company-scoped via the incident) ───────────────────────────────

router.post('/runbooks', requireScope(POLICY), (req, res) => {
  const incidentId = typeof req.body.incidentId === 'string' ? req.body.incidentId : '';
  const templateId = typeof req.body.templateId === 'string' ? req.body.templateId : '';
  if (!incidentId || !templateId) return res.status(400).json({ error: 'incidentId and templateId are required' });
  const incident = db.getIncidentById(incidentId);
  if (!incident || !canSeeCompany(req.user, incident.companyId)) return res.status(404).json({ error: 'Incident not found' });
  const template = db.getIrTemplateById(templateId);
  if (!template) return res.status(404).json({ error: 'Template not found' });
  const rb = db.createIrRunbook({
    companyId: incident.companyId, incidentId, templateId, templateName: template.name,
    phases: snapshotTemplate(template), actor: actorOf(req),
  });
  if (rb === 'exists') return res.status(409).json({ error: 'exists', detail: 'incident already has a runbook' });
  db.appendAuditEvent('ir_runbook_activated', actorOf(req), { runbookId: rb.id, incidentId, companyId: incident.companyId, templateId, templateName: template.name });
  return res.status(201).json(db._irRunbookToApi(rb));
});

router.get('/runbooks', requireScope(POLICY), (req, res) => {
  const incidentId = String(req.query.incidentId || '');
  if (!incidentId) return res.status(400).json({ error: 'incidentId is required' });
  const rb = db.getIrRunbookByIncident(incidentId);
  if (!rb || !canSeeCompany(req.user, rb.companyId)) return res.status(404).json({ error: 'Runbook not found' });
  return res.json(db._irRunbookToApi(rb));
});

router.patch('/runbooks/:id/steps/:phaseIdx/:stepIdx', requireScope(POLICY), (req, res) => {
  const rb = scopedRunbook(req, res);
  if (!rb) return;
  if (rb.status === 'completed') return res.status(409).json({ error: 'conflict', detail: 'runbook is completed' });
  try {
    applyStepUpdate(rb, Number(req.params.phaseIdx), Number(req.params.stepIdx), {
      status: req.body?.status, note: req.body?.note, actor: actorOf(req), now: Date.now(),
    });
    db.persistIrRunbook(rb.id);
    db.appendAuditEvent('ir_runbook_step', actorOf(req), {
      runbookId: rb.id, companyId: rb.companyId, phaseIdx: Number(req.params.phaseIdx), stepIdx: Number(req.params.stepIdx),
      status: req.body?.status, note: req.body?.note ?? null,
    });
    return res.json(db._irRunbookToApi(rb));
  } catch (e) { return handleIrError(res, e, 'step_update'); }
});

router.post('/runbooks/:id/complete', requireScope(POLICY), async (req, res) => {
  const rb = scopedRunbook(req, res);
  if (!rb) return;
  if (rb.status === 'completed') return res.status(409).json({ error: 'conflict', detail: 'already completed' });
  if (!canComplete(rb)) return res.status(409).json({ error: 'conflict', detail: 'all steps must be done or skipped first' });
  let done;
  try {
    done = db.completeIrRunbook(rb.id, actorOf(req));
    db.appendAuditEvent('ir_runbook_completed', actorOf(req), { runbookId: rb.id, companyId: rb.companyId, incidentId: rb.incidentId });
  } catch (e) { return handleIrError(res, e, 'complete'); }
  // Best-effort narrative draft — never blocks or fails completion.
  try {
    const incident = db.getIncidentById(rb.incidentId);
    if (incident) {
      const { draft, model } = await draftNarrative(incident, hydrateSignalRefs(incident, db), rb, defaultNarrativeDeps);
      if (draft) db.updateIrRunbookNarrative(rb.id, { draft, model });
    }
  } catch (e) { console.error('[ir] narrative draft failed:', e); }
  return res.json(db._irRunbookToApi(db.getIrRunbookById(rb.id) ?? done));
});

router.post('/runbooks/:id/redraft', requireScope(POLICY), async (req, res) => {
  const rb = scopedRunbook(req, res);
  if (!rb) return;
  try {
    const incident = db.getIncidentById(rb.incidentId);
    if (!incident) return res.status(409).json({ error: 'conflict', detail: 'incident record unavailable' });
    const { draft, model } = await draftNarrative(incident, hydrateSignalRefs(incident, db), rb, defaultNarrativeDeps);
    if (draft) db.updateIrRunbookNarrative(rb.id, { draft, model });
    return res.json(db._irRunbookToApi(db.getIrRunbookById(rb.id)));
  } catch (e) { return handleIrError(res, e, 'redraft'); }
});

router.patch('/runbooks/:id/narrative', requireScope(POLICY), (req, res) => {
  const rb = scopedRunbook(req, res);
  if (!rb) return;
  const approved = req.body?.approved;
  if (typeof approved !== 'string' || !approved.trim()) return res.status(422).json({ error: 'invalid_payload', detail: 'approved narrative text is required' });
  const updated = db.updateIrRunbookNarrative(rb.id, { approved: approved.trim().slice(0, 8000), approvedBy: actorOf(req) });
  db.appendAuditEvent('ir_narrative_approved', actorOf(req), { runbookId: rb.id, companyId: rb.companyId });
  return res.json(db._irRunbookToApi(updated));
});

router.patch('/runbooks/:id/meta', requireScope(POLICY), (req, res) => {
  const rb = scopedRunbook(req, res);
  if (!rb) return;
  const updated = db.updateIrRunbookMeta(rb.id, { popiaFlag: req.body?.popiaFlag, recommendations: req.body?.recommendations });
  return res.json(db._irRunbookToApi(updated));
});

router.get('/runbooks/:id/report', requireScope(POLICY), (req, res) => {
  const rb = scopedRunbook(req, res);
  if (!rb) return;
  try {
    return res.json(buildPostIncidentReport(rb.id, db));
  } catch (e) { return handleIrError(res, e, 'report'); }
});

module.exports = router;
