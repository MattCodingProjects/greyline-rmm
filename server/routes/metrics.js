const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireScope } = require('../middleware/routePolicy.js');

router.get('/:clientId/latest', requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', param: 'clientId' } }), (req, res) => {
  res.json(db.getLatestMetric(req.params.clientId));
});

router.get('/:clientId/history', requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', param: 'clientId' } }), (req, res) => {
  res.json(db.getMetricHistory(req.params.clientId, 100));
});

module.exports = router;
