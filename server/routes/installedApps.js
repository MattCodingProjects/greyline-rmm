const express = require('express');
const router = express.Router();
const db = require('../db.js');
const { requireScope } = require('../middleware/routePolicy.js');

router.get('/aggregate', requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', list: true } }), (req, res) => {
  const allowed = req.allowedClientIds;
  const agg = db.getAggregatedInstalledApps();
  if (allowed === null) return res.json(agg);
  const scoped = agg
    .map(a => ({ ...a, devices: a.devices.filter(d => allowed.has(d.clientId)) }))
    .filter(a => a.devices.length > 0)
    .map(a => ({ ...a, versions: [...new Set(a.devices.map(d => d.version))].sort() }));
  res.json(scoped);
});

router.get('/client/:id', requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', param: 'id' } }), (req, res) => {
  const snapshot = db.getInstalledApps(req.params.id);
  if (!snapshot) return res.status(404).json({ error: 'no inventory' });
  res.json(snapshot);
});

module.exports = router;
