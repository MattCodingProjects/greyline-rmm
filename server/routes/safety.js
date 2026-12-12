const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const { requireScope } = require('../middleware/routePolicy.js');
const auditVerify = require('../auditVerify.js');

// GET /api/dispatch-halt — current kill-switch state.
router.get('/dispatch-halt', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => {
  res.json(db.getDispatchHalt());
});

// PATCH /api/dispatch-halt — flip a halt at fleet/company/client scope.
router.patch('/dispatch-halt', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => {
  const { scope, id, halted, reason } = req.body || {};
  if (!['fleet', 'company', 'client'].includes(scope)) {
    return res.status(400).json({ error: "scope must be 'fleet'|'company'|'client'" });
  }
  if (scope !== 'fleet' && !id) {
    return res.status(400).json({ error: 'id required for company/client scope' });
  }
  const by = req.user?.email || req.user?.id || 'unknown';
  const state = db.setDispatchHalt(scope, id || null, !!halted, { by, reason });
  audit.log(req, 'dispatch_halt.toggle', `scope=${scope} id=${id || '-'} halted=${!!halted}`);
  db.appendAuditEvent('kill_switch_toggled', by, { scope, id: id || null, halted: !!halted, reason: reason || null });
  res.json({ state });
});

// GET /api/audit/verify — walk the tamper-evident chain.
router.get('/audit/verify', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), async (req, res) => {
  const internal = db.verifyAuditChain();
  const anchored = await auditVerify.verifyAuditChainAnchored({ fireAlarm: true });
  res.json({ internal, anchored });
});

// POST /api/audit/attest-checkpoint — deliberate operator attestation of the
// current retention checkpoint (quarantine recovery / go-live bootstrap).
// This is the ONLY sanctioned non-creation-time attest path: inspect the chain
// (compare with R2 snapshots) BEFORE calling — attesting blesses the boundary.
router.post('/audit/attest-checkpoint', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), async (req, res) => {
  const auditAnchor = require('../auditAnchor.js');
  if (!db.getCheckpointEntry()) return res.status(404).json({ error: 'no checkpoint in the audit chain' });
  try {
    const cp = await auditAnchor.attestCurrentCheckpoint();
    const by = req.user?.email || req.user?.id || 'unknown';
    db.appendAuditEvent('checkpoint_attested', by, { droppedThrough: cp.droppedThrough, droppedHash: cp.droppedHash });
    audit.log(req, 'audit.checkpoint_attested', `droppedThrough=${cp.droppedThrough}`);
    res.json({ attested: true, ...cp });
  } catch (e) {
    res.status(502).json({ error: 'PSR attest failed: ' + e.message });
  }
});

module.exports = router;
