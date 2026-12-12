const db = require('../db.js');

// Returns a Set of clientIds the user may see/act on, or null for unrestricted
// access. Admins see the whole fleet. A per-tenant orchestrator bearer is scoped
// to its single companyId (it carries `companyId`, not `companyIds`); any other
// role is scoped to the companies on their user record (req.user.companyIds).
//
// Orchestrator MUST be scoped here, not treated as global: orchestrator-bearer
// auth is valid on /api/actions/* (incl. GET /api/actions/recent), so a tenant-A
// token must never resolve to tenant-B devices. (Matches assertCanActOn, which
// gates dispatch on client.companyId === user.companyId.)
function allowedClientIds(user) {
  if (user?.role === 'admin') return null;
  const companies = user?.role === 'orchestrator'
    ? new Set(user?.companyId ? [user.companyId] : [])
    : new Set(user?.companyIds ?? []);
  return new Set(
    db.getAllClients().filter(c => companies.has(c.companyId)).map(c => c.id),
  );
}

// True if `user` may see/act on the given clientId.
function canSeeClient(user, clientId) {
  const allowed = allowedClientIds(user);
  return allowed === null || allowed.has(clientId);
}

// Companies a user may see: admin → null (all); orchestrator → its single
// companyId; any other role → the companies on their user record.
function allowedCompanyIds(user) {
  if (user?.role === 'admin') return null;
  if (user?.role === 'orchestrator') return new Set(user?.companyId ? [user.companyId] : []);
  return new Set(user?.companyIds ?? []);
}

function canSeeCompany(user, companyId) {
  const allowed = allowedCompanyIds(user);
  return allowed === null || allowed.has(companyId);
}

// ── Shared /api/security/* route guards ─────────────────────────────────────
// Both return null after writing the HTTP response when the guard fails, so
// handlers read: `const company = resolveCompany(req, res, raw); if (!company) return;`

// Validates a caller-supplied companyId: 400 when absent/non-string, 404 when
// outside the caller's scope. Deliberately does NOT disclose whether the
// company exists. Returns the companyId string.
function requireCompanyId(req, res, raw) {
  const companyId = typeof raw === 'string' ? raw : '';
  if (!companyId) { res.status(400).json({ error: 'companyId is required' }); return null; }
  if (!canSeeCompany(req.user, companyId)) { res.status(404).json({ error: 'Company not found' }); return null; }
  return companyId;
}

// requireCompanyId + existence: 404 when the company is unknown. Returns the
// company row.
function resolveCompany(req, res, raw) {
  const companyId = requireCompanyId(req, res, raw);
  if (!companyId) return null;
  const company = db.getCompany(companyId);
  if (!company) { res.status(404).json({ error: 'Company not found' }); return null; }
  return company;
}

// Canonical audit-log actor for a request.
function actorOf(req) {
  return req.user?.email || req.user?.id || 'unknown';
}

module.exports = { allowedClientIds, canSeeClient, allowedCompanyIds, canSeeCompany, requireCompanyId, resolveCompany, actorOf };
