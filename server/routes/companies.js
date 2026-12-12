const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const socketEmit = require('../socketEmit.js');
const { requireScope } = require('../middleware/routePolicy.js');
const decommission = require('../decommission.js');

function sanitizeString(value, maxLength) {
  if (typeof value !== 'string') return undefined;
  return value.replace(/[\x00-\x1F\x7F]/g, '').slice(0, maxLength);
}

router.get('/',
  requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'company', list: true } }),
  (req, res) => {
    const visible = req.allowedCompanyIds; // Set|null injected by the policy
    const companies = db.getAllCompanies()
      .filter(c => visible === null || visible.has(c.id))
      .map(c => {
        const clients = db.getAllClients().filter(cl => cl.companyId === c.id);
        return {
          ...c,
          deviceCount: clients.length,
          onlineCount: clients.filter(cl => cl.status === 'online').length,
        };
      });
    res.json(companies);
  });

router.post('/', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => {
  const name = sanitizeString(req.body.name, 128);
  if (!name) return res.status(400).json({ error: 'name is required' });
  const company = db.createCompany({
    name,
    contactName: sanitizeString(req.body.contactName, 128) || '',
    contactEmail: sanitizeString(req.body.contactEmail, 256) || '',
    alertThresholds: req.body.alertThresholds || {},
    notifyEmails: Array.isArray(req.body.notifyEmails) ? req.body.notifyEmails.slice(0, 10) : [],
    notifySeverities: Array.isArray(req.body.notifySeverities) ? req.body.notifySeverities : ['CRITICAL'],
    notifyEnabled: !!req.body.notifyEnabled,
  });
  audit.log(req, 'company.create', `id=${company.id} name=${name}`);
  res.status(201).json(company);
});

router.get('/:id',
  requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'company', param: 'id' } }),
  (req, res) => {
    // The policy already 404s an out-of-scope company. Keep the not-found check:
    const company = db.getCompany(req.params.id);
    if (!company) return res.status(404).json({ error: 'Company not found' });
    const clients = db.getAllClients().filter(c => c.companyId === company.id);
    res.json({
      ...company,
      deviceCount: clients.length,
      onlineCount: clients.filter(c => c.status === 'online').length,
      devices: clients,
    });
  });

router.patch('/:id', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => {
  const fields = {};
  if (req.body.name !== undefined) {
    const v = sanitizeString(req.body.name, 128);
    if (v === '') return res.status(400).json({ error: 'name cannot be empty' });
    fields.name = v;
  }
  if (req.body.contactName !== undefined) fields.contactName = sanitizeString(req.body.contactName, 128);
  if (req.body.contactEmail !== undefined) fields.contactEmail = sanitizeString(req.body.contactEmail, 256);
  if (req.body.alertThresholds !== undefined) fields.alertThresholds = req.body.alertThresholds;
  if (req.body.notifyEmails !== undefined) fields.notifyEmails = Array.isArray(req.body.notifyEmails) ? req.body.notifyEmails.slice(0, 10) : [];
  if (req.body.notifySeverities !== undefined) fields.notifySeverities = Array.isArray(req.body.notifySeverities) ? req.body.notifySeverities : ['CRITICAL'];
  if (req.body.notifyEnabled !== undefined) fields.notifyEnabled = !!req.body.notifyEnabled;

  const updated = db.updateCompany(req.params.id, fields);
  if (!updated) return res.status(404).json({ error: 'Company not found' });
  audit.log(req, 'company.update', `id=${req.params.id} fields=${Object.keys(fields).join(',')}`);

  // Push updated thresholds to connected agents for this company
  if (fields.alertThresholds !== undefined) {
    const clients = db.getAllClients().filter(c => c.companyId === req.params.id);
    const thresholds = db.getMergedThresholds(req.params.id);
    clients.forEach(c => {
      req.io.to(`agent:${c.id}`).emit('config_update', { thresholds });
    });
  }

  socketEmit.emitForCompany(req.io, 'company_updated', updated.id, updated);
  res.json(updated);
});

router.delete('/:id', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => {
  const ok = db.deleteCompany(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Company not found' });
  audit.log(req, 'company.delete', `id=${req.params.id}`);
  socketEmit.emitForCompany(req.io, 'company_deleted', req.params.id, { id: req.params.id });
  socketEmit.broadcastClientList(req.io);
  res.json({ ok: true });
});

// Permanently offboard a whole customer: every device (device flow each),
// orchestrator tokens, enrollment codes, PSR identities, then the company
// record itself. Idempotent — a re-POST retries failed external steps.
router.post('/:id/decommission', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), async (req, res) => {
  const company = db.getCompany(req.params.id);
  const tomb = db.getTombstoneForCompanyId(req.params.id);
  if (!company && !tomb) return res.status(404).json({ error: 'Company not found' });
  const canonical = company ? company.name : tomb.displayName;
  if (req.body?.confirmName !== canonical) {
    return res.status(400).json({ error: `confirmName must exactly match '${canonical}'` });
  }
  // Verify each offered per-device stop signature against the SESSION user's
  // own keys (staleness + replay too). Invalid ones are DROPPED (never relayed
  // or sealed) and degrade to per-device warnings — never blocking the ban.
  const offered = req.body?.stopProvenances || {};
  const stopProvenances = {};
  const stopRejections = {};
  for (const [clientId, sp] of Object.entries(offered)) {
    const v = decommission.verifyStopProvenance(req.user, clientId, sp);
    if (v.ok) stopProvenances[clientId] = v.stopProvenance;
    else if (v.reason) stopRejections[clientId] = v.reason;
  }
  const out = await decommission.decommissionCompany(req.params.id, {
    io: req.io,
    actor: req.user?.email || req.user?.id || 'unknown',
    stopProvenances,
    stopRejections,
  });
  audit.log(req, 'company.decommission', `id=${req.params.id} devices=${out.results.length} psr=${out.company.psrDeregistered} warnings=${out.warnings.length}`);
  res.json(out);
});

module.exports = router;
