const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const { requireScope } = require('../middleware/routePolicy.js');

// Tombstone registry: what has been decommissioned, by whom, with what
// residual warnings. Lift (DELETE) reopens onboarding for that device/company
// name — the purged data does NOT come back.
router.get('/', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => {
  res.json(db.listTombstones());
});

router.delete('/:id', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => {
  const tomb = db.listTombstones().find(t => t.id === req.params.id);
  if (!tomb || !db.removeTombstone(req.params.id)) {
    return res.status(404).json({ error: 'tombstone not found' });
  }
  audit.log(req, 'decommission.lift', `id=${req.params.id} kind=${tomb.kind} name=${tomb.displayName}`);
  db.appendAuditEvent('decommission_lifted', req.user?.email || req.user?.id || 'unknown', {
    tombstoneId: tomb.id, kind: tomb.kind,
    ...(tomb.clientId ? { clientId: tomb.clientId } : {}),
    ...(tomb.companyId ? { companyId: tomb.companyId } : {}),
  });
  res.json({ ok: true });
});

module.exports = router;
