const express = require('express');
const db = require('../db.js');
const { generateAgentToken, hashAgentToken, matchesAgentKey } = require('../auth.js');
const requireAuth = require('../middleware/requireAuth.js');
const audit = require('../audit.js');
const psrClient = require('../psrClient.js');
const ec = require('../enrollmentCodes.js');
const { requireScope } = require('../middleware/routePolicy.js');

const router = express.Router();

// Enrollment-code enforcement gate. When on, ALL AGENT_KEY-based provisioning is
// closed (legacy onboard AND /enroll self-heal) — onboarding must go through a
// per-company enrollment code, so no shared baked secret provisions a device.
const enforceCodesOn = () => ['1', 'true'].includes((process.env.ENFORCE_ENROLLMENT_CODES || '').toLowerCase());

// This router is mounted BEFORE the global requireAuth (see index.js) and is
// entirely self-contained: each route authenticates itself (AGENT_KEY /
// bootstrap key via matchesAgentKey — accepts AGENT_KEY or a rotation-window
// AGENT_KEY_NEXT, or — for /tokens/:id — a local requireAuth
// session check). requireScope({access:'self'}) is a tag-only no-op pass-
// through (same convention as orchestratorTokens.js) that satisfies the
// boot-time assertAllRoutesPolicied completeness check without altering any
// of these routers' existing auth decisions.
router.post('/enroll', requireScope({ access: 'self' }), (req, res) => {
  const { clientId, legacyKey } = req.body || {};
  if (typeof clientId !== 'string' || clientId.length === 0 || clientId.length > 128) {
    return res.status(400).json({ error: 'clientId required (1-128 chars)' });
  }
  // Enrollment-code cutover: with enforcement on, the AGENT_KEY-based enroll path is
  // disabled entirely — reject BEFORE inspecting the key so a wrong key is
  // indistinguishable from a right one (no side-channel). A token-less device must
  // re-provision through the code-based onboard flow, not the shared secret.
  if (enforceCodesOn()) {
    audit.log(req, 'agent_enroll_failure', `clientId=${clientId} reason=enrollment_codes_enforced`);
    return res.status(403).json({ error: 'legacy enroll disabled; provision via an enrollment code' });
  }
  if (!matchesAgentKey(legacyKey)) {
    audit.log(req, 'agent_enroll_failure', `clientId=${clientId}`);
    return res.status(401).json({ error: 'invalid legacy key' });
  }
  if (db.getTombstoneForClient(clientId)) {
    audit.log(req, 'agent_enroll_failure', `clientId=${clientId} reason=decommissioned`);
    return res.status(403).json({ error: 'device decommissioned' });
  }
  // Anti-impersonation: the shared AGENT_KEY (baked into every distributed exe)
  // is NOT sufficient to mint a token for a clientId that is already provisioned.
  // A legitimate first-run enroll is always for a brand-new random uuid4 that has
  // no token yet; a clientId with an existing active token means this is either an
  // attacker impersonating a real device or a re-provision that must go through the
  // GUI onboard flow (which proves the operator/company binding) or a token rotation
  // that presents the existing credential. Fail closed.
  if (db.getAgentTokensForClient(clientId).length > 0) {
    audit.log(req, 'agent_enroll_failure', `clientId=${clientId} reason=already_provisioned`);
    return res.status(409).json({ error: 'device already provisioned; re-provision via onboarding' });
  }
  const token = generateAgentToken();
  const hash = hashAgentToken(token);
  db.createAgentToken({ clientId, tokenHash: hash });
  audit.log(req, 'agent_enroll_success', `clientId=${clientId}`);
  res.json({ clientId, token });
});

router.post('/onboard', requireScope({ access: 'self' }), async (req, res) => {
  const { clientId, bootstrapKey, company, personName, phone, clientName, os, enrollmentCode, deviceToken } = req.body || {};

  // ── Auth: enrollment code path or legacy bootstrap-key path ─────────────
  let codeRec = null;
  if (enrollmentCode) {
    // Code path: no bootstrapKey required; company is derived from the code.
    codeRec = db.getEnrollmentCodeByHash(ec.hashEnrollmentCode(enrollmentCode));
    const v = ec.validateCodeRecord(codeRec);
    if (!v.ok) {
      audit.log(req, 'agent_onboard_failure', `clientId=${clientId ?? '<missing>'} reason=code_${v.reason}`);
      return res.status(401).json({ error: `enrollment code ${v.reason.replace(/_/g, ' ')}` });
    }
  }

  // ── Enforce enrollment codes (optional feature gate) ──────────────────────
  // MUST run before the legacy bootstrapKey check: when enforcement is on, a
  // codeless onboard is rejected with 403 without ever inspecting the key, so
  // an invalid key can never be distinguished from a valid one (no side-channel).
  if (!codeRec && enforceCodesOn()) {
    audit.log(req, 'agent_onboard_failure', `reason=enrollment_code_required`);
    return res.status(403).json({ error: 'enrollment code required' });
  }

  if (!codeRec) {
    // Legacy path: bootstrapKey required; caller supplies company by name.
    if (!matchesAgentKey(bootstrapKey)) {
      audit.log(req, 'agent_onboard_failure', `clientId=${clientId ?? '<missing>'} reason=bad_key`);
      return res.status(401).json({ error: 'invalid bootstrap key' });
    }
  }

  // ── Field validation ─────────────────────────────────────────────────────
  const reqStr = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 128;
  if (codeRec) {
    // Code path: company comes from the code — do not require or trust body.company.
    if (!reqStr(clientId) || !reqStr(personName) || !reqStr(phone)) {
      return res.status(400).json({ error: 'clientId, personName, phone are required (1-128 chars)' });
    }
  } else {
    if (!reqStr(clientId) || !reqStr(company) || !reqStr(personName) || !reqStr(phone)) {
      return res.status(400).json({ error: 'clientId, company, personName, phone are required (1-128 chars)' });
    }
  }
  if (!/^\+[0-9]{6,15}$/.test(phone.trim())) {
    return res.status(400).json({ error: 'phone must be E.164, e.g. +27821234567' });
  }

  const cid = clientId.trim();
  // Decommissioned devices may never re-onboard (lift the tombstone first).
  if (db.getTombstoneForClient(cid)) {
    audit.log(req, 'agent_onboard_failure', `clientId=${cid} reason=decommissioned`);
    return res.status(403).json({ error: 'device decommissioned' });
  }

  // ── Resolve company ───────────────────────────────────────────────────────
  let companyRec;
  if (codeRec) {
    // Company is authoritative from the code; a body.company field is ignored.
    companyRec = db.getCompany(codeRec.companyId);
    if (!companyRec) {
      audit.log(req, 'agent_onboard_failure', `clientId=${cid} reason=code_company_missing`);
      return res.status(400).json({ error: 'code company no longer exists' });
    }
  } else {
    // A decommissioned company must not be resurrected via free-text
    // find-or-create under the same name.
    if (db.getTombstoneForCompanyName(company.trim())) {
      audit.log(req, 'agent_onboard_failure', `clientId=${cid} reason=company_decommissioned`);
      return res.status(403).json({ error: 'company decommissioned' });
    }
    // Legacy: find-or-create by free-text name.
    companyRec = db.getCompanyByName(company.trim());
    if (!companyRec) companyRec = db.createCompany({ name: company.trim() });
  }

  // ── Anti-hijack: block cross-company re-onboard ───────────────────────────
  // A legitimate re-onboard (GUI retry, PSR-pending finish) is always SAME company.
  // Re-onboarding an existing device into a DIFFERENT company — reachable on the
  // legacy path where `company` is attacker-supplied free text and the shared
  // AGENT_KEY is baked into every exe — would revoke the real device's token and
  // pull it cross-tenant. Refuse; genuine company moves go through the dashboard.
  const priorClient = db.getClient(cid);
  if (priorClient && priorClient.companyId && priorClient.companyId !== companyRec.id) {
    audit.log(req, 'agent_onboard_failure', `clientId=${cid} reason=cross_company_reonboard prior=${priorClient.companyId} attempted=${companyRec.id}`);
    return res.status(403).json({ error: 'device already belongs to another company; move it via the dashboard' });
  }

  // ── Anti-hijack: an already-provisioned device's OWNER is immutable here ────
  // The cross-company guard stops a tenant move; this stops a WITHIN-company
  // hijack. The shared AGENT_KEY + a known clientId (a non-secret uuid4 in
  // ProgramData) must NOT let a caller rebind an existing device's owner
  // name/phone — that would revoke the real device's token AND repoint its
  // helpdesk/bot identity to the caller's number. The only legitimate re-onboard
  // is the PSR-pending finish/retry, which always resends the SAME owner, so a
  // same-owner re-onboard passes untouched. An owner CHANGE requires proof of
  // possession of the device's current token (the pending retry holds it) — the
  // sole recovery path for a mistyped number during setup. Fail closed otherwise.
  if (priorClient && db.getAgentTokensForClient(cid).length > 0) {
    const sameOwner = (priorClient.ownerPhone || '') === phone.trim()
      && (priorClient.ownerName || '') === personName.trim();
    if (!sameOwner) {
      const proof = typeof deviceToken === 'string' && deviceToken.length > 0
        ? db.getAgentTokenByHash(hashAgentToken(deviceToken))
        : null;
      if (!proof || proof.clientId !== cid) {
        audit.log(req, 'agent_onboard_failure', `clientId=${cid} reason=owner_change_denied`);
        return res.status(403).json({ error: 'device already provisioned to a different owner; reassign it from the dashboard' });
      }
    }
  }

  // ── Compute isNewDevice BEFORE upsertClient (consume-once rule) ───────────
  // A re-onboard or PSR-retry of an existing device must NOT increment usedCount.
  const existingClient = codeRec ? db.getClient(cid) : null;
  const isNewDevice = codeRec && (!existingClient || existingClient.companyId !== companyRec.id);

  // ── Upsert device ─────────────────────────────────────────────────────────
  db.upsertClient({
    id: cid, name: (clientName || cid), companyId: companyRec.id,
    company: companyRec.name, ownerName: personName.trim(), ownerPhone: phone.trim(),
    os: os || undefined,
  });

  // ── Issue agent token (revoke any prior active tokens first) ──────────────
  // Re-onboard (or PSR-retry) must not leave stale active tokens behind.
  db.getAgentTokensForClient(cid).forEach(t => db.revokeAgentToken(t.id));
  const token = generateAgentToken();
  db.createAgentToken({ clientId: cid, tokenHash: hashAgentToken(token) });

  // ── Consume enrollment code use — new devices only ────────────────────────
  if (isNewDevice) db.consumeEnrollmentCodeUse(codeRec.id);

  // ── PSR identity registration ─────────────────────────────────────────────
  let tenantId = null;
  try {
    const psr = await psrClient.registerIdentity({
      company: companyRec.name, personName: personName.trim(),
      phone: phone.trim(), clientId: cid, friendlyName: (clientName || cid),
    });
    tenantId = psr.tenantId;
    db.updateCompany(companyRec.id, { psrTenantId: tenantId });
  } catch (e) {
    if (/\b409\b/.test(e.message)) {
      audit.log(req, 'agent_onboard_identity_conflict', `clientId=${cid} err=${e.message}`);
      return res.status(409).json({ error: 'This number is already registered to another person.' });
    }
    audit.log(req, 'agent_onboard_identity_pending', `clientId=${cid} err=${e.message}`);
    return res.json({ token, companyId: companyRec.id, companyName: companyRec.name, identityStatus: 'pending', message: 'Device connected. Phone registration pending — retry to finish.' });
  }

  audit.log(req, 'agent_onboard_success', `clientId=${cid} companyId=${companyRec.id} tenantId=${tenantId} via=${codeRec ? 'code codeId=' + codeRec.id : 'legacy'}`);

  // Discoverability breadcrumb: a freshly onboarded company still needs its
  // per-company orchestrator token minted + propagated to the chatbot before
  // chatbot remote actions work. Run scripts/provision-orchestrator-token.js.
  if (db.getOrchestratorTokensForCompany(companyRec.id).length === 0) {
    audit.log(req, 'orchestrator_token_provisioning_needed', `companyId=${companyRec.id} tenantId=${tenantId}`);
  }

  res.json({ token, companyId: companyRec.id, companyName: companyRec.name, tenantId });
});

// GET /api/agents/companies was removed (pentest F3): it returned the entire
// customer company roster to anyone presenting the shared AGENT_KEY, which is baked
// into every distributed exe. Onboarding no longer needs it — the enrollment-code
// path derives the company from the code, and the legacy free-text path degrades to
// manual company entry (client fetch_company_names() already tolerates a non-200).

router.delete('/tokens/:id', requireScope({ access: 'self' }), requireAuth, (req, res) => {
  const ok = db.revokeAgentToken(req.params.id);
  if (!ok) return res.status(404).json({ error: 'token not found' });
  audit.log(req, 'agent_token_revoked', `tokenId=${req.params.id}`);
  res.json({ ok: true, tokenId: req.params.id });
});

module.exports = router;
