const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const { canSeeClient } = require('../middleware/scope.js');
const socketEmit = require('../socketEmit.js');
const { requireScope } = require('../middleware/routePolicy.js');

router.get('/', requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', list: true } }), (req, res) => {
  const allowed = req.allowedClientIds;
  const alerts = db.getAlerts(200)
    .filter(a => allowed === null || allowed.has(a.client_id))
    .map(a => {
      const client = db.getClient(a.client_id);
      return { ...a, client_name: client?.name, company: client?.company };
    });
  res.json(alerts);
});

router.get('/:clientId', requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', param: 'clientId' } }), (req, res) => {
  res.json(db.getClientAlerts(req.params.clientId, 100));
});

// Resolve an alert by numeric id, enforcing that the caller may see its device.
// Returns the alert if visible, or null (treated as 404) otherwise.
function visibleAlert(req) {
  const alert = db.getAlertById(parseInt(req.params.id));
  if (!alert) return null;
  if (!canSeeClient(req.user, alert.client_id)) return null;
  return alert;
}

router.patch('/:id/resolve', requireScope({ access: 'session', role: 'any', mfa: 'required' }), (req, res) => {
  if (!visibleAlert(req)) return res.status(404).json({ error: 'Alert not found' });
  const alert = db.resolveAlert(parseInt(req.params.id));
  if (!alert) return res.status(404).json({ error: 'Alert not found' });
  audit.log(req, 'alert.resolve', `id=${req.params.id}`);
  socketEmit.emitForClient(req.io, 'alert_updated', alert.client_id, alert);
  res.json(alert);
});

router.delete('/:id', requireScope({ access: 'session', role: 'any', mfa: 'required' }), (req, res) => {
  const target = visibleAlert(req);
  if (!target) return res.status(404).json({ error: 'Alert not found' });
  const ok = db.deleteAlert(parseInt(req.params.id));
  if (!ok) return res.status(404).json({ error: 'Alert not found' });
  audit.log(req, 'alert.delete', `id=${req.params.id}`);
  // Scope by the deleted alert's device so cross-tenant operators/agents don't
  // learn an alert id disappeared on a device they can't see.
  socketEmit.emitForClient(req.io, 'alert_deleted', target.client_id, { id: parseInt(req.params.id) });
  res.json({ ok: true });
});

module.exports = router;
