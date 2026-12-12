const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireScope } = require('../middleware/routePolicy.js');
const { canSeeCompany, requireCompanyId, resolveCompany, actorOf } = require('../middleware/scope.js');
const { ingestAuditReport } = require('../security/ingest.js');
const { buildReportData } = require('../security/reportData.js');
const { AuditSchemaError } = require('../security/auditSchema.js');

const FINDING_STATUSES = new Set(['open', 'in_progress', 'resolved', 'ignored']);

// POST /api/security/scans  — ingest an audit-tool JSON for a company
router.post('/scans', requireScope({ access: 'session', role: 'any', mfa: 'required' }), async (req, res) => {
  const company = resolveCompany(req, res, req.body.companyId);
  if (!company) return;
  try {
    const result = await ingestAuditReport({ raw: req.body.report, companyId: company.id, actor: actorOf(req), db });
    return res.status(201).json(result);
  } catch (e) {
    if (e instanceof AuditSchemaError) return res.status(422).json({ error: 'invalid_report', detail: e.message });
    // Express 4 does NOT auto-catch throws from an async handler (no global error middleware here),
    // so re-throwing would crash the whole multi-tenant process. Return an explicit 500, log server-side.
    console.error('[security] ingest failed:', e);
    return res.status(500).json({ error: 'ingest_failed' });
  }
});

// GET /api/security/scans?companyId=  — list a company's scans
router.get('/scans', requireScope({ access: 'session', role: 'any', mfa: 'required' }), (req, res) => {
  const companyId = requireCompanyId(req, res, req.query.companyId);
  if (!companyId) return;
  return res.json(db.listSecurityScans(companyId));
});

// GET /api/security/scans/:id  — one scan + findings
router.get('/scans/:id', requireScope({ access: 'session', role: 'any', mfa: 'required' }), (req, res) => {
  const scan = db.getSecurityScan(req.params.id);
  if (!scan || !canSeeCompany(req.user, scan.companyId)) return res.status(404).json({ error: 'Scan not found' });
  return res.json(scan);
});

// GET /api/security/scans/:id/report  — report DTO for the dashboard report view
router.get('/scans/:id/report', requireScope({ access: 'session', role: 'any', mfa: 'required' }), (req, res) => {
  const scan = db.getSecurityScan(req.params.id);
  if (!scan || !canSeeCompany(req.user, scan.companyId)) return res.status(404).json({ error: 'Scan not found' });
  return res.json(buildReportData(req.params.id, db));
});

// PATCH /api/security/findings/:id  — update remediation status
router.patch('/findings/:id', requireScope({ access: 'session', role: 'any', mfa: 'required' }), (req, res) => {
  const status = req.body.status;
  if (!FINDING_STATUSES.has(status)) return res.status(400).json({ error: 'invalid status' });
  const finding = db.securityFindingById(req.params.id); // helper added in Task 5
  const companyId = finding?.companyId;
  if (!companyId || !canSeeCompany(req.user, companyId)) return res.status(404).json({ error: 'Finding not found' });
  const updated = db.updateSecurityFindingStatus(req.params.id, status);
  if (!updated) return res.status(404).json({ error: 'Finding not found' });
  db.appendAuditEvent('security_finding_status_changed', actorOf(req), {
    findingId: req.params.id, companyId, status,
  });
  return res.json(updated);
});

module.exports = router;
