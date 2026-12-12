const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireScope } = require('../middleware/routePolicy.js');
const { canSeeCompany, requireCompanyId, resolveCompany, actorOf } = require('../middleware/scope.js');
const { ingestEdrAlerts } = require('../security/edr/ingest.js');
const { EdrSchemaError } = require('../security/edr/schema.js');

const POLICY = { access: 'session', role: 'any', mfa: 'required' };

router.post('/ingest', requireScope(POLICY), async (req, res) => {
  const company = resolveCompany(req, res, req.body.companyId);
  if (!company) return;
  try {
    const result = await ingestEdrAlerts({ rawPayload: req.body.payload, companyId: company.id, actor: actorOf(req), db });
    return res.status(201).json(result);
  } catch (e) {
    if (e instanceof EdrSchemaError) return res.status(422).json({ error: 'invalid_payload', detail: e.message });
    // Express 4 does NOT auto-catch throws from an async handler (no global error middleware here),
    // so re-throwing would crash the whole multi-tenant process. Return an explicit 500, log server-side.
    console.error('[edr] ingest failed:', e);
    return res.status(500).json({ error: 'ingest_failed' });
  }
});

router.get('/alerts', requireScope(POLICY), (req, res) => {
  const companyId = requireCompanyId(req, res, req.query.companyId);
  if (!companyId) return;
  return res.json(db.listEdrAlerts(companyId, { limit: 200 }).map(db._edrAlertToApi));
});

router.patch('/alerts/:id/reviewed', requireScope(POLICY), (req, res) => {
  const alert = db.getEdrAlertById(req.params.id);
  if (!alert || !canSeeCompany(req.user, alert.companyId)) return res.status(404).json({ error: 'Alert not found' });
  const updated = db.markEdrAlertReviewed(req.params.id);
  if (!updated) return res.status(404).json({ error: 'Alert not found' });
  db.appendAuditEvent('edr_alert_reviewed', actorOf(req), { alertId: req.params.id, companyId: alert.companyId });
  return res.json(db._edrAlertToApi(updated));
});

module.exports = router;
