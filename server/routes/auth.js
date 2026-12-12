const express = require('express');
const db = require('../db.js');
const {
  verifyLoginPassword, createSession, destroySession,
  createMfaChallenge, consumeMfaChallenge, genBackupCodes, hashBackupCode,
} = require('../auth.js');
const totp = require('../totp.js');
const requireAuth = require('../middleware/requireAuth.js');
const audit = require('../audit.js');
const { requireScope } = require('../middleware/routePolicy.js');

const router = express.Router();
const IS_PROD = process.env.NODE_ENV === 'production';
const MFA_ISSUER = 'Greyline Monitor';

function setSessionCookie(res, sessionId) {
  res.cookie('sid', sessionId, {
    httpOnly: true,
    secure: IS_PROD,
    sameSite: 'strict',
    maxAge: 12 * 60 * 60 * 1000,
  });
}

// This router is mounted BEFORE the global requireAuth/requireMfaEnrollment
// chain (see index.js), so authenticated routes below keep their own local
// `requireAuth` to actually populate req.user; requireScope runs right after
// it as the policy tag (its 'session' branch needs req.user already set —
// unlike routers mounted after the global requireAuth, where requireScope
// can be literally first). Pre-session routes (login) have no req.user to
// check, so requireScope({access:'public'}) is genuinely first there.
//
// Every authenticated route here is mfa:'exempt': un-enrolled admins must be
// able to reach /mfa/setup etc. to enrol a second factor in the first place,
// since /api/auth/* sits outside the global MFA-enrollment gate.
router.post('/login', requireScope({ access: 'public' }), async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'email and password required' });
  }
  const user = db.getUserByEmail(email);
  // Constant-time: always run one bcrypt (dummy when the account is absent) so response
  // time can't distinguish a real email from a fake one (pentest F2).
  if (!(await verifyLoginPassword(password, user && user.passwordHash))) {
    audit.log(req, 'login_failure', `email=${email}`);
    return res.status(401).json({ error: 'invalid credentials' });
  }

  // Opt-in MFA: if enabled, the password is correct but a second factor is
  // required before we hand out a session. Non-MFA users are unchanged.
  if (user.mfaEnabled === true) {
    const mfaToken = createMfaChallenge(user.id);
    audit.log({ ...req, user }, 'login_mfa_challenge');
    return res.json({ mfaRequired: true, mfaToken });
  }

  const { sessionId } = createSession(user.id);
  setSessionCookie(res, sessionId);
  audit.log({ ...req, user }, 'login_success');
  res.json({ user: { id: user.id, email: user.email, role: user.role, companyIds: user.companyIds } });
});

// Second step for MFA-enabled users: exchange a valid TOTP or backup code for a session.
router.post('/login/mfa', requireScope({ access: 'public' }), (req, res) => {
  const { mfaToken, code } = req.body || {};
  if (typeof mfaToken !== 'string' || typeof code !== 'string') {
    return res.status(400).json({ error: 'mfaToken and code required' });
  }
  const userId = consumeMfaChallenge(mfaToken);
  if (!userId) return res.status(401).json({ error: 'invalid or expired challenge' });
  const user = db.getUserById(userId);
  if (!user || user.mfaEnabled !== true) return res.status(401).json({ error: 'invalid challenge' });

  // Single-use: consume the code so a captured TOTP can't be replayed within
  // its ~90s validity window from another IP.
  let ok = totp.consumeTotp(user.id, user.mfaSecret, code);
  if (!ok && Array.isArray(user.mfaBackupCodes)) {
    // Backup code: single-use. Remove it on success.
    const h = hashBackupCode(code);
    const idx = user.mfaBackupCodes.indexOf(h);
    if (idx !== -1) {
      const remaining = user.mfaBackupCodes.slice();
      remaining.splice(idx, 1);
      db.updateUserMfa(user.id, { mfaBackupCodes: remaining });
      ok = true;
    }
  }
  if (!ok) {
    audit.log({ ...req, user }, 'login_mfa_failure');
    return res.status(401).json({ error: 'invalid code' });
  }

  const { sessionId } = createSession(user.id);
  setSessionCookie(res, sessionId);
  audit.log({ ...req, user }, 'login_success');
  res.json({ user: { id: user.id, email: user.email, role: user.role, companyIds: user.companyIds } });
});

// Begin enrollment: generate a pending secret + otpauth URL (for a QR code).
router.post('/mfa/setup', requireAuth, requireScope({ access: 'session', role: 'any', mfa: 'exempt' }), (req, res) => {
  if (req.user.role === 'orchestrator') return res.status(401).json({ error: 'session required' });
  const secret = totp.generateSecret();
  db.updateUserMfa(req.user.id, { mfaPendingSecret: secret });
  const otpauthUrl = totp.otpauthUrl(secret, { label: req.user.email, issuer: MFA_ISSUER });
  res.json({ secret, otpauthUrl });
});

// Confirm enrollment: verify a code against the pending secret, then enable.
router.post('/mfa/enable', requireAuth, requireScope({ access: 'session', role: 'any', mfa: 'exempt' }), (req, res) => {
  if (req.user.role === 'orchestrator') return res.status(401).json({ error: 'session required' });
  const { code } = req.body || {};
  const user = db.getUserById(req.user.id);
  if (!user.mfaPendingSecret) return res.status(400).json({ error: 'no pending MFA setup; call /mfa/setup first' });
  if (typeof code !== 'string' || !totp.verifyTotp(user.mfaPendingSecret, code)) {
    return res.status(401).json({ error: 'invalid code' });
  }
  const backupCodes = genBackupCodes(10);
  db.updateUserMfa(user.id, {
    mfaEnabled: true,
    mfaSecret: user.mfaPendingSecret,
    mfaPendingSecret: null,
    mfaBackupCodes: backupCodes.map(hashBackupCode),
  });
  audit.log(req, 'mfa_enabled');
  res.json({ backupCodes }); // shown ONCE
});

// Disable MFA: requires a current valid code.
router.post('/mfa/disable', requireAuth, requireScope({ access: 'session', role: 'any', mfa: 'exempt' }), (req, res) => {
  if (req.user.role === 'orchestrator') return res.status(401).json({ error: 'session required' });
  const { code } = req.body || {};
  const user = db.getUserById(req.user.id);
  if (user.mfaEnabled !== true) return res.status(400).json({ error: 'MFA not enabled' });
  if (typeof code !== 'string' || !totp.verifyTotp(user.mfaSecret, code)) {
    return res.status(401).json({ error: 'invalid code' });
  }
  db.updateUserMfa(user.id, { mfaEnabled: false, mfaSecret: null, mfaPendingSecret: null, mfaBackupCodes: [] });
  audit.log(req, 'mfa_disabled');
  res.json({ ok: true });
});

router.post('/logout', requireAuth, requireScope({ access: 'session', role: 'any', mfa: 'exempt' }), (req, res) => {
  destroySession(req.sessionId);
  res.clearCookie('sid');
  audit.log(req, 'logout');
  res.json({ ok: true });
});

router.get('/me', requireAuth, requireScope({ access: 'session', role: 'any', mfa: 'exempt' }), (req, res) => {
  const { id, email, role, companyIds, mfaEnabled } = req.user;
  res.json({ user: { id, email, role, companyIds, mfaEnabled: mfaEnabled === true } });
});

// ── Operator action-signing keys (SP-4 Wave C) ───────────────────────────────
// Session-only; a user manages only their own keys. The public key is enrolled
// here and distributed to agents via buildAgentConfig; the private key never
// leaves the operator's browser.
router.post('/signing-keys', requireAuth, requireScope({ access: 'session', role: 'any', mfa: 'exempt' }), (req, res) => {
  if (req.user.role === 'orchestrator') return res.status(401).json({ error: 'session required' });
  const { pub, keyId, label, mfaCode } = req.body || {};
  if (typeof pub !== 'string' || !pub || typeof keyId !== 'string' || !keyId) {
    return res.status(400).json({ error: 'pub and keyId required' });
  }
  // Proof-of-possession step-up. A signing key grants authority to sign remote
  // actions (that run even on operatorEnforce devices), so enrolling one must not
  // be possible from a bare stolen session cookie. Require a fresh, single-use MFA
  // code. Operators/admins are force-MFA'd, so this path is always available; a
  // non-MFA account must enrol a second factor first.
  const fullUser = db.getUserById(req.user.id);
  if (fullUser?.mfaEnabled !== true) {
    return res.status(403).json({ error: 'enrol MFA before enrolling a signing key' });
  }
  // consumeTotp (not verifyTotp): single-use, and it shares the consumed-code set
  // with the login path — so a code already used to log in can't be replayed here,
  // and a captured code can't enroll multiple keys within its validity window.
  if (typeof mfaCode !== 'string' || !totp.consumeTotp(fullUser.id, fullUser.mfaSecret, mfaCode)) {
    audit.log(req, 'operator_signing_key_enroll_denied', `keyId=${keyId} reason=step_up_required`);
    return res.status(401).json({ error: 'a valid current MFA code is required to enrol a signing key' });
  }
  const safeLabel = typeof label === 'string' ? label.slice(0, 128) : '';
  db.addUserSigningKey(req.user.id, { keyId, pub, label: safeLabel });
  audit.log(req, 'operator_signing_key_enrolled', `keyId=${keyId}`);
  res.status(201).json({ keyId });
});

router.get('/signing-keys', requireAuth, requireScope({ access: 'session', role: 'any', mfa: 'exempt' }), (req, res) => {
  if (req.user.role === 'orchestrator') return res.status(401).json({ error: 'session required' });
  res.json(db.getUserSigningKeys(req.user.id));
});

router.delete('/signing-keys/:keyId', requireAuth, requireScope({ access: 'session', role: 'any', mfa: 'exempt' }), (req, res) => {
  if (req.user.role === 'orchestrator') return res.status(401).json({ error: 'session required' });
  // Proof-of-possession step-up, symmetric with enrollment (POST above). Revoking a
  // signing key mutates the operator's action-signing posture; a bare stolen session
  // cookie must not be able to do it. Require a fresh, single-use MFA code.
  const fullUser = db.getUserById(req.user.id);
  if (fullUser?.mfaEnabled !== true) {
    return res.status(403).json({ error: 'enrol MFA before managing signing keys' });
  }
  const { mfaCode } = req.body || {};
  if (typeof mfaCode !== 'string' || !totp.consumeTotp(fullUser.id, fullUser.mfaSecret, mfaCode)) {
    audit.log(req, 'operator_signing_key_revoke_denied', `keyId=${req.params.keyId} reason=step_up_required`);
    return res.status(401).json({ error: 'a valid current MFA code is required to revoke a signing key' });
  }
  // Guard: don't strand enforce-enabled devices by removing the last operator key.
  // Key distribution is fleet-global, so any operatorEnforce device needs >=1 key fleet-wide.
  const remaining = db.getAllOperatorKeys().filter(k => k.keyId !== req.params.keyId);
  if (remaining.length === 0 && db.getAllClients().some(c => c && c.operatorEnforce)) {
    return res.status(409).json({ error: 'cannot revoke the last operator key while a device requires signed actions; disable operatorEnforce on those devices first' });
  }
  db.removeUserSigningKey(req.user.id, req.params.keyId);
  audit.log(req, 'operator_signing_key_revoked', `keyId=${req.params.keyId}`);
  res.json({ ok: true });
});

module.exports = router;
