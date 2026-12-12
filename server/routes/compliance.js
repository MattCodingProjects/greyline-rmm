const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireScope } = require('../middleware/routePolicy.js');
const { resolveCompany, actorOf } = require('../middleware/scope.js');
const { buildPopiaReport } = require('../security/compliance/popiaReport.js');

const POLICY = { access: 'session', role: 'any', mfa: 'required' };

router.get('/attestation', requireScope(POLICY), (req, res) => {
  const company = resolveCompany(req, res, req.query.companyId);
  if (!company) return;
  return res.json(db.getComplianceAttestation(company.id));
});

router.put('/attestation', requireScope(POLICY), (req, res) => {
  const company = resolveCompany(req, res, req.body.companyId);
  if (!company) return;
  const updated = db.upsertComplianceAttestation(company.id, req.body, actorOf(req));
  db.appendAuditEvent('compliance_attestation_updated', actorOf(req), {
    companyId: company.id, backupsTested: updated.backupsTested, encryptionAtRest: updated.encryptionAtRest,
    mfaEnforced: updated.mfaEnforced, awarenessTraining: updated.awarenessTraining,
  });
  return res.json(updated);
});

router.get('/popia', requireScope(POLICY), (req, res) => {
  const company = resolveCompany(req, res, req.query.companyId);
  if (!company) return;
  return res.json(buildPopiaReport(company.id, db, company.name));
});

module.exports = router;
