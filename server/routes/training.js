const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireScope } = require('../middleware/routePolicy.js');
const { canSeeCompany, requireCompanyId, resolveCompany, actorOf } = require('../middleware/scope.js');
const { parseModulePayload, parsePackCreatePayload, parseNarrativePayload, parseSessionPayload, TrainingSchemaError, TrainingConflictError } = require('../security/training/schema.js');
const { snapshotModules, buildSignalSnapshot } = require('../security/training/packs.js');
const { draftPersonalisation, defaultPersonaliseDeps } = require('../security/training/personalise.js');
const { buildTrainingPackDoc } = require('../security/training/packData.js');

const POLICY = { access: 'session', role: 'any', mfa: 'required' };
const ADMIN = { access: 'session', role: 'admin', mfa: 'required' };

// Resolve a pack + enforce company visibility from the stored record.
function scopedPack(req, res) {
  const p = db.getTrainingPackById(req.params.id);
  if (!p || !canSeeCompany(req.user, p.companyId)) { res.status(404).json({ error: 'Pack not found' }); return null; }
  return p;
}

function handleTrainingError(res, e, action) {
  if (e instanceof TrainingSchemaError) return res.status(422).json({ error: 'invalid_payload', detail: e.message });
  if (e instanceof TrainingConflictError) return res.status(409).json({ error: 'conflict', detail: e.message });
  // Express 4 does NOT auto-catch async throws; return an explicit 500 rather
  // than crashing the multi-tenant process.
  console.error(`[training] ${action} failed:`, e);
  return res.status(500).json({ error: `${action}_failed` });
}

// ── Modules (fleet-wide; writes admin-only) ──────────────────────────────────

router.get('/modules', requireScope(POLICY), (req, res) => {
  return res.json(db.listTrainingModules().map(db._trainingModuleToApi));
});

router.post('/modules', requireScope(ADMIN), (req, res) => {
  try {
    const parsed = parseModulePayload(req.body);
    const row = db.createTrainingModule(parsed);
    if (row === 'slug_exists') return res.status(409).json({ error: 'slug_exists', detail: 'a module with this slug already exists' });
    if (row === 'limit') return res.status(409).json({ error: 'limit', detail: 'module library is at its 30-module cap' });
    db.appendAuditEvent('training_module_created', actorOf(req), { moduleId: row.id, slug: row.slug, title: row.title });
    return res.status(201).json(db._trainingModuleToApi(row));
  } catch (e) { return handleTrainingError(res, e, 'module_create'); }
});

router.patch('/modules/:id', requireScope(ADMIN), (req, res) => {
  try {
    if (!db.getTrainingModuleById(req.params.id)) return res.status(404).json({ error: 'Module not found' });
    const parsed = parseModulePayload(req.body);
    const row = db.updateTrainingModule(req.params.id, parsed);
    if (row === 'slug_exists') return res.status(409).json({ error: 'slug_exists', detail: 'a module with this slug already exists' });
    db.appendAuditEvent('training_module_updated', actorOf(req), { moduleId: row.id, slug: row.slug, title: row.title });
    return res.json(db._trainingModuleToApi(row));
  } catch (e) { return handleTrainingError(res, e, 'module_update'); }
});

router.delete('/modules/:id', requireScope(ADMIN), (req, res) => {
  const result = db.deleteTrainingModule(req.params.id);
  if (result === null) return res.status(404).json({ error: 'Module not found' });
  if (result === 'protected') return res.status(409).json({ error: 'protected', detail: 'default and last-remaining modules cannot be deleted' });
  db.appendAuditEvent('training_module_deleted', actorOf(req), { moduleId: req.params.id, slug: result.slug });
  return res.json({ deleted: true });
});

router.post('/modules/reset-defaults', requireScope(ADMIN), (req, res) => {
  const rows = db.resetDefaultTrainingModules();
  db.appendAuditEvent('training_module_reset', actorOf(req), { count: rows.length });
  return res.json(rows.map(db._trainingModuleToApi));
});

// ── Packs (company-scoped, copy-on-create, approval-gated narrative) ─────────

router.post('/packs', requireScope(POLICY), async (req, res) => {
  let pack;
  try {
    const { companyId, moduleIds } = parsePackCreatePayload(req.body);
    const company = db.getCompany(companyId);
    if (!company || !canSeeCompany(req.user, companyId)) return res.status(404).json({ error: 'Company not found' });
    const modules = moduleIds.map((id) => db.getTrainingModuleById(id));
    if (modules.some((m) => !m)) return res.status(404).json({ error: 'Module not found' });
    pack = db.createTrainingPack({
      companyId, createdBy: actorOf(req),
      modules: snapshotModules(modules),
      signalSnapshot: buildSignalSnapshot(companyId, db),
    });
    db.appendAuditEvent('training_pack_created', actorOf(req), {
      packId: pack.id, companyId, moduleSlugs: pack.modules.map((m) => m.slug),
      emailThreats: pack.signalSnapshot.emailThreats.total, openFindings: pack.signalSnapshot.vulnFindings.open,
    });
  } catch (e) { return handleTrainingError(res, e, 'pack_create'); }
  // Best-effort personalisation draft — never blocks or fails creation.
  try {
    const company = db.getCompany(pack.companyId);
    const { draft, model } = await draftPersonalisation(pack, company?.name ?? '', defaultPersonaliseDeps);
    if (draft) db.updateTrainingPackNarrative(pack.id, { draft, model });
  } catch (e) { console.error('[training] personalisation draft failed:', e); }
  return res.status(201).json(db._trainingPackToApi(db.getTrainingPackById(pack.id)));
});

router.get('/packs', requireScope(POLICY), (req, res) => {
  const companyId = requireCompanyId(req, res, req.query.companyId);
  if (!companyId) return;
  return res.json(db.listTrainingPacks(companyId).map(db._trainingPackToApi));
});

router.get('/packs/:id', requireScope(POLICY), (req, res) => {
  const p = scopedPack(req, res);
  if (!p) return;
  return res.json(db._trainingPackToApi(p));
});

router.post('/packs/:id/redraft', requireScope(POLICY), async (req, res) => {
  const p = scopedPack(req, res);
  if (!p) return;
  try {
    const company = db.getCompany(p.companyId);
    const { draft, model } = await draftPersonalisation(p, company?.name ?? '', defaultPersonaliseDeps);
    if (draft) db.updateTrainingPackNarrative(p.id, { draft, model });
    db.appendAuditEvent('training_pack_redrafted', actorOf(req), { packId: p.id, companyId: p.companyId, gotDraft: !!draft });
    return res.json({ ...db._trainingPackToApi(db.getTrainingPackById(p.id)), redrafted: !!draft });
  } catch (e) { return handleTrainingError(res, e, 'redraft'); }
});

router.patch('/packs/:id/narrative', requireScope(POLICY), (req, res) => {
  const p = scopedPack(req, res);
  if (!p) return;
  try {
    const approved = parseNarrativePayload(req.body);
    const updated = db.updateTrainingPackNarrative(p.id, { approved, approvedBy: actorOf(req) });
    db.appendAuditEvent('training_narrative_approved', actorOf(req), { packId: p.id, companyId: p.companyId });
    return res.json(db._trainingPackToApi(updated));
  } catch (e) { return handleTrainingError(res, e, 'narrative_approve'); }
});

router.get('/packs/:id/report', requireScope(POLICY), (req, res) => {
  const p = scopedPack(req, res);
  if (!p) return;
  try {
    return res.json(buildTrainingPackDoc(p.id, db));
  } catch (e) { return handleTrainingError(res, e, 'report'); }
});

// ── Sessions (company-scoped delivery evidence) ──────────────────────────────

router.post('/sessions', requireScope(POLICY), (req, res) => {
  try {
    const parsed = parseSessionPayload(req.body);
    const company = db.getCompany(parsed.companyId);
    if (!company || !canSeeCompany(req.user, parsed.companyId)) return res.status(404).json({ error: 'Company not found' });
    if (parsed.packId) {
      const pack = db.getTrainingPackById(parsed.packId);
      if (!pack || pack.companyId !== parsed.companyId) return res.status(404).json({ error: 'Pack not found' });
    }
    const row = db.createTrainingSession({ ...parsed, deliveredBy: actorOf(req) });
    db.appendAuditEvent('training_session_recorded', actorOf(req), {
      sessionId: row.id, companyId: parsed.companyId, deliveredAt: row.deliveredAt,
      topics: row.topics, audienceCount: row.audienceCount,
    });
    return res.status(201).json(db._trainingSessionToApi(row));
  } catch (e) { return handleTrainingError(res, e, 'session_record'); }
});

router.get('/sessions', requireScope(POLICY), (req, res) => {
  const companyId = requireCompanyId(req, res, req.query.companyId);
  if (!companyId) return;
  return res.json(db.listTrainingSessions(companyId).map(db._trainingSessionToApi));
});

router.delete('/sessions/:id', requireScope(POLICY), (req, res) => {
  const s = db.getTrainingSessionById(req.params.id);
  if (!s || !canSeeCompany(req.user, s.companyId)) return res.status(404).json({ error: 'Session not found' });
  db.deleteTrainingSession(s.id);
  db.appendAuditEvent('training_session_deleted', actorOf(req), { sessionId: s.id, companyId: s.companyId, deliveredAt: s.deliveredAt });
  return res.json({ deleted: true });
});

module.exports = router;
