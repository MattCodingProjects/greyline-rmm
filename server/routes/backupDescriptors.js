const express = require('express');
const db = require('../db.js');
const { getSession, safeEqual } = require('../auth.js');
const { mfaEnrollmentRequired } = require('../middleware/requireMfaEnrollment.js');
const audit = require('../audit.js');
const { requireScope } = require('../middleware/routePolicy.js');

const router = express.Router();

// Self-contained auth (mounted BEFORE the global requireAuth). Accepts EITHER a
// dedicated BACKUP_DESCRIPTOR_API_KEY bearer (PSR, at R2 provisioning) OR an
// MFA-enrolled admin cookie session. The device/orchestrator bearer can never reach
// here. The monitor stores the signed descriptor OPAQUELY — it never verifies it; the
// agent verifies it against its baked PSR key.
function requireIngestAuth(req, res, next) {
  const key = process.env.BACKUP_DESCRIPTOR_API_KEY;
  const authHeader = req.headers?.authorization;
  if (key && authHeader && authHeader.startsWith('Bearer ')) {
    if (safeEqual(authHeader.slice('Bearer '.length).trim(), key)) {
      req.user = { id: 'backup-descriptor-key', role: 'provisioner', email: null };
      return next();
    }
  }
  const sid = req.cookies?.sid;
  if (sid) {
    const session = getSession(sid);
    const user = session ? db.getUserById(session.userId) : null;
    if (user) {
      if (user.role !== 'admin') return res.status(403).json({ error: 'admin required' });
      if (mfaEnrollmentRequired(user)) return res.status(403).json({ error: 'MFA enrollment required', code: 'mfa_enrollment_required' });
      req.user = user;
      return next();
    }
  }
  return res.status(401).json({ error: 'unauthorized' });
}

router.post('/', requireScope({ access: 'self' }), requireIngestAuth, (req, res) => {
  const { clientId, descriptor, sig } = req.body || {};
  if (typeof clientId !== 'string' || !clientId) {
    return res.status(400).json({ error: 'clientId required' });
  }
  if (typeof descriptor !== 'object' || descriptor === null || Array.isArray(descriptor) || typeof sig !== 'string' || !sig) {
    return res.status(400).json({ error: 'descriptor (object) and sig (string) required' });
  }
  // Binding + shape (A1/A3): the signed descriptor must bind to THIS client and have
  // well-typed fields, so a valid descriptor for one device can't be pinned onto another
  // (silent backup DoS) and hostile field types can't reach the audit string. The monitor
  // still does NOT verify the signature — that's the agent's job against its baked key.
  if (descriptor.clientId !== clientId) {
    return res.status(400).json({ error: 'descriptor clientId must match the target clientId' });
  }
  if (typeof descriptor.keyId !== 'string' || !descriptor.keyId
      || typeof descriptor.issuedAt !== 'number' || !Number.isFinite(descriptor.issuedAt)
      || typeof descriptor.repo !== 'object' || descriptor.repo === null || Array.isArray(descriptor.repo)) {
    return res.status(400).json({ error: 'descriptor must have clientId, keyId (string), issuedAt (number), repo (object)' });
  }
  const client = db.getClient(clientId);
  if (!client) {
    return res.status(404).json({ error: 'client not found' });
  }
  // Monotonicity (defense-in-depth): reject a descriptor that is not strictly newer
  // than the one already stored. The agent enforces this too, but a freshly
  // reinstalled agent holds no pin — so a trusted-credential holder replaying an
  // OLD-but-validly-signed descriptor could silently repoint that agent at a stale
  // repo. Rejecting a non-increasing issuedAt server-side closes the reinstall window.
  const prior = client.backupRepoDescriptor?.descriptor;
  if (prior && typeof prior.issuedAt === 'number' && descriptor.issuedAt <= prior.issuedAt) {
    audit.log(req, 'backup_repo_descriptor_rejected', `clientId=${clientId} reason=stale issuedAt=${descriptor.issuedAt} prior=${prior.issuedAt}`);
    return res.status(409).json({ error: 'descriptor issuedAt must exceed the currently stored descriptor' });
  }
  const updated = db.updateClient(clientId, { backupRepoDescriptor: { descriptor, sig } });
  if (!updated) return res.status(404).json({ error: 'client not found' });
  // Seal into the tamper-evident hash chain (A2) — this write controls which repo a device
  // trusts, so a mis-bind must be provable via GET /api/audit/verify.
  db.appendAuditEvent('backup_repo_descriptor_ingested', req.user?.id || 'provisioner',
    { clientId, keyId: descriptor.keyId, issuedAt: descriptor.issuedAt });
  audit.log(req, 'backup_repo_descriptor_ingested', `clientId=${clientId} keyId=${descriptor.keyId} issuedAt=${descriptor.issuedAt}`);
  res.json({ ok: true, clientId });
});

module.exports = router;
