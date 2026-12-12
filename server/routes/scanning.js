const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireScope } = require('../middleware/routePolicy.js');
const { resolveCompany, actorOf } = require('../middleware/scope.js');

const POLICY = { access: 'session', role: 'any', mfa: 'required' };

// ── IPv4 CIDR containment ────────────────────────────────────────────────
// target is in-scope iff its network falls entirely within one of
// approvedRanges: same or narrower prefix (target.prefix >= approved.prefix)
// and the target's network address, masked to the approved prefix, matches
// the approved network address. An exact match (equal CIDR) is in scope.
function _ipToInt(ip) {
  return ip.split('.').reduce((acc, octet) => (acc << 8) | (Number(octet) & 0xff), 0) >>> 0;
}

function _parseCidr(cidr) {
  const [ip, prefixStr] = String(cidr).split('/');
  const prefix = Number(prefixStr);
  if (!ip || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const octets = ip.split('.');
  if (octets.length !== 4 || octets.some((o) => !/^\d{1,3}$/.test(o) || Number(o) < 0 || Number(o) > 255)) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { network: _ipToInt(ip) & mask, prefix, mask };
}

function isInScope(target, approvedRanges) {
  const t = _parseCidr(target);
  if (!t) return false;
  return (approvedRanges || []).some((approved) => {
    const a = _parseCidr(approved);
    if (!a) return false;
    if (t.prefix < a.prefix) return false; // target broader than the approved range
    return (t.network & a.mask) === a.network;
  });
}

router.get('/profile', requireScope(POLICY), (req, res) => {
  const company = resolveCompany(req, res, req.query.companyId);
  if (!company) return;
  return res.json({
    profile: db.getScanProfile(company.id),
    discoveredSubnets: db.getDiscoveredSubnets(company.id),
    lastScan: db.getLastScanStatus(company.id),
  });
});

router.patch('/profile', requireScope(POLICY), (req, res) => {
  const company = resolveCompany(req, res, req.body.companyId);
  if (!company) return;
  const companyId = company.id;
  const actor = actorOf(req);
  const patch = req.body.patch || {};
  let updated;
  try {
    updated = db.updateScanProfile(companyId, patch, actor);
  } catch (e) {
    return res.status(422).json({ error: 'invalid_scan_profile', detail: e.message });
  }
  if (patch.approvedRanges !== undefined) {
    db.appendAuditEvent('scan_scope_approved', actor, { companyId, approvedRanges: updated.approvedRanges });
  }
  // Push the new scanProfile to every agent for this company immediately.
  // Without this, an operator who approves a subnet then clicks "Scan now"
  // races the agent's stale (heartbeat-reconciled, so up to one interval
  // stale) in-memory profile: the dashboard shows success while the agent
  // silently refuses the scan as out-of-scope. Mirrors how clients.js pushes
  // serverProfile/ransomwareProfile/etc on PATCH.
  const companyClients = db.getAllClients().filter((c) => c.companyId === companyId);
  for (const client of companyClients) {
    req.io.to('agent:' + client.id).emit('config_update', { scanProfile: updated });
  }
  return res.json(updated);
});

router.post('/scan-now', requireScope(POLICY), (req, res) => {
  const company = resolveCompany(req, res, req.body.companyId);
  if (!company) return;
  const companyId = company.id;
  const target = typeof req.body.target === 'string' ? req.body.target : '';
  if (!target) return res.status(400).json({ error: 'target is required' });
  const profile = db.getScanProfile(companyId);
  // The `enabled` flag is the master switch (spec §3.5): it gates ALL
  // scanning, including on-demand. Checked before the scope check so a
  // disabled-but-in-scope request gets the more specific error.
  if (!profile.enabled) {
    return res.status(409).json({ error: 'scanning_disabled' });
  }
  if (!isInScope(target, profile.approvedRanges)) {
    return res.status(422).json({ error: 'out_of_scope' });
  }
  const actor = actorOf(req);
  // scan_now must reach the scanning AGENT, not dashboard sockets: agents
  // join room `agent:${clientId}` on connect (see index.js) and are the only
  // thing that can execute a scan. emitForCompany() is dashboard-only (it
  // explicitly excludes agent sockets), so it can't be used here.
  const companyClients = db.getAllClients().filter((c) => c.companyId === companyId);
  for (const client of companyClients) {
    req.io.to('agent:' + client.id).emit('scan_now', { target });
  }
  db.appendAuditEvent('scan_dispatched', actor, { companyId, target });
  return res.json({ dispatched: true, agents: companyClients.length });
});

module.exports = router;
