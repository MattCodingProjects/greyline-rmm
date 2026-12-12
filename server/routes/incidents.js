const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireScope } = require('../middleware/routePolicy.js');
const { canSeeCompany, actorOf } = require('../middleware/scope.js');
const { hydrateSignalRefs } = require('../security/soc/hydrate.js');
const { emitIncident } = require('../security/soc/emit.js');

const POLICY = { access: 'session', role: 'any', mfa: 'required' };

function _withCompanyName(row) {
  return { ...row, companyName: db.getCompany(row.companyId)?.name ?? row.companyId };
}

router.get('/', requireScope(POLICY), (req, res) => {
  const requested = String(req.query.companyId || '');
  if (requested && !canSeeCompany(req.user, requested)) return res.status(404).json({ error: 'Company not found' });
  // Admin: fleet-wide. Scoped users: their companies only. (Orchestrator role
  // never reaches this route — routePolicy 401s it on session-access routes.)
  const scopeCompanies = req.user.role === 'admin' ? null : (req.user.companyIds ?? []);
  const companyIds = requested ? [requested] : scopeCompanies;
  const statuses = String(req.query.status || 'open,acknowledged').split(',').map((s) => s.trim()).filter(Boolean);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
  return res.json(db.listIncidents({ companyIds, statuses, limit }).map(_withCompanyName));
});

router.get('/:id', requireScope(POLICY), (req, res) => {
  const inc = db.getIncidentById(req.params.id);
  if (!inc || !canSeeCompany(req.user, inc.companyId)) return res.status(404).json({ error: 'Incident not found' });
  const related = inc.relatedIncidentId ? db.getIncidentById(inc.relatedIncidentId) : null;
  return res.json({
    ..._withCompanyName(db._incidentToApi(inc)),
    signals: hydrateSignalRefs(inc, db),
    related: related ? { id: related.id, title: related.title, status: related.status } : null,
  });
});

router.patch('/:id/status', requireScope(POLICY), (req, res) => {
  const inc = db.getIncidentById(req.params.id);
  if (!inc || !canSeeCompany(req.user, inc.companyId)) return res.status(404).json({ error: 'Incident not found' });
  const status = req.body?.status;
  if (status !== 'acknowledged' && status !== 'resolved') return res.status(400).json({ error: 'status must be acknowledged or resolved' });
  const actor = actorOf(req);
  const from = inc.status; // capture before mutation — inc is a live reference to the store row
  const updated = db.updateIncidentStatus(req.params.id, status, actor, req.body?.note);
  if (updated === 'invalid_transition') return res.status(409).json({ error: 'invalid_transition', from: inc.status, to: status });
  if (!updated) return res.status(404).json({ error: 'Incident not found' });
  db.appendAuditEvent('incident_status_changed', actor, { incidentId: inc.id, companyId: inc.companyId, from, to: status });
  emitIncident('incident_updated', inc.companyId, updated);
  return res.json(updated);
});

module.exports = router;
