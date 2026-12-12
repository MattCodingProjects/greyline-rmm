const express = require('express');
const db = require('../db.js');
const { getSession, generateAgentToken, hashAgentToken, safeEqual } = require('../auth.js');
const { mfaEnrollmentRequired } = require('../middleware/requireMfaEnrollment.js');
const audit = require('../audit.js');
const { requireScope } = require('../middleware/routePolicy.js');

const router = express.Router();

// Self-contained auth. This router is mounted BEFORE the global requireAuth +
// requireMfaEnrollment (see index.js), so it re-implements the pieces it needs.
// Accepts EITHER a dedicated PROVISION_API_KEY bearer OR an MFA-enrolled admin
// cookie session. The device/orchestrator bearer (scoped to /api/actions in
// requireAuth) can never reach here.
function requireProvisionAuth(req, res, next) {
  // 1. Dedicated provisioning bearer — only when configured.
  const key = process.env.PROVISION_API_KEY;
  const authHeader = req.headers?.authorization;
  if (key && authHeader && authHeader.startsWith('Bearer ')) {
    const presented = authHeader.slice('Bearer '.length).trim();
    if (safeEqual(presented, key)) {
      req.user = { id: 'provision-key', role: 'provisioner', email: null };
      return next();
    }
  }
  // 2. Admin cookie session — must be MFA-enrolled when enforcement is on.
  const sid = req.cookies?.sid;
  if (sid) {
    const session = getSession(sid);
    const user = session ? db.getUserById(session.userId) : null;
    if (user) {
      if (user.role !== 'admin') {
        return res.status(403).json({ error: 'admin required' });
      }
      if (mfaEnrollmentRequired(user)) {
        return res.status(403).json({ error: 'MFA enrollment required', code: 'mfa_enrollment_required' });
      }
      req.user = user;
      return next();
    }
  }
  return res.status(401).json({ error: 'provisioning auth required' });
}

router.use(requireProvisionAuth);

// POST /api/orchestrator-tokens  { companyId, label? }  → mint, return plaintext once
router.post('/', requireScope({ access: 'self' }), (req, res) => {
  const { companyId, label } = req.body || {};
  if (typeof companyId !== 'string' || companyId.trim().length === 0) {
    return res.status(400).json({ error: 'companyId is required' });
  }
  if (label != null && (typeof label !== 'string' || label.length > 128)) {
    return res.status(400).json({ error: 'label must be a string of at most 128 chars' });
  }
  const cid = companyId.trim();
  const company = db.getCompany(cid);
  if (!company) return res.status(404).json({ error: 'company not found' });

  const token = generateAgentToken();
  const rec = db.createOrchestratorToken({ companyId: cid, tokenHash: hashAgentToken(token), label: label || null });
  audit.log(req, 'orchestrator_token_minted', `companyId=${cid} tokenId=${rec.id}`);

  const psrTenantId = company.psrTenantId || null;
  const out = {
    tokenId: rec.id,
    companyId: cid,
    companyName: company.name,
    psrTenantId,
    token,
    chatbotEntry: psrTenantId ? { tenantId: psrTenantId, token } : null,
    psrEntry: { companyId: cid, token },
  };
  if (!psrTenantId) out.warning = 'company has no PSR tenant yet — chatbot cannot be keyed';
  res.status(201).json(out);
});

// GET /api/orchestrator-tokens/status  → per-company provisioning state (no plaintext)
router.get('/status', requireScope({ access: 'self' }), (req, res) => {
  const companies = db.getAllCompanies().map(c => {
    const activeTokenCount = db.getOrchestratorTokensForCompany(c.id).length;
    return {
      companyId: c.id,
      name: c.name,
      psrTenantId: c.psrTenantId || null,
      activeTokenCount,
      needsProvisioning: !!c.psrTenantId && activeTokenCount === 0,
    };
  });
  res.json({ companies });
});

// GET /api/orchestrator-tokens  → token metadata (no hashes)
router.get('/', requireScope({ access: 'self' }), (req, res) => {
  res.json(db.listOrchestratorTokens());
});

// DELETE /api/orchestrator-tokens/:id  → revoke
router.delete('/:id', requireScope({ access: 'self' }), (req, res) => {
  const ok = db.revokeOrchestratorToken(req.params.id);
  if (!ok) return res.status(404).json({ error: 'token not found' });
  audit.log(req, 'orchestrator_token_revoked', `id=${req.params.id}`);
  res.json({ ok: true, id: req.params.id });
});

module.exports = router;
module.exports.requireProvisionAuth = requireProvisionAuth;
