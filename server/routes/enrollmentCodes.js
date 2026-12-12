const express = require('express');
const db      = require('../db.js');
const audit   = require('../audit.js');
const ec      = require('../enrollmentCodes.js');
const { requireScope } = require('../middleware/routePolicy.js');

const router = express.Router();

const MAX_USES_CAP  = 500;
const TTL_HOURS_CAP = 720;
const LABEL_MAX_LEN = 128;

function publicView(c) {
  const now = Date.now();
  const status = c.revoked              ? 'revoked'
    : now > c.expiresAt                 ? 'expired'
    : c.usedCount >= c.maxUses          ? 'exhausted'
    : 'active';
  return {
    id:          c.id,
    companyId:   c.companyId,
    companyName: c.companyName,
    label:       c.label,
    maxUses:     c.maxUses,
    usedCount:   c.usedCount,
    expiresAt:   c.expiresAt,
    createdBy:   c.createdBy,
    createdAt:   c.createdAt,
    lastUsedAt:  c.lastUsedAt,
    status,
  };
}

// POST /api/enrollment-codes — generate a new code
router.post('/', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => {
  const { companyId, maxUses, ttlHours, label } = req.body || {};

  const company = companyId && db.getCompany(companyId);
  if (!company) {
    return res.status(400).json({ error: 'unknown companyId' });
  }
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > MAX_USES_CAP) {
    return res.status(400).json({ error: `maxUses must be an integer in [1, ${MAX_USES_CAP}]` });
  }
  if (!Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > TTL_HOURS_CAP) {
    return res.status(400).json({ error: `ttlHours must be an integer in [1, ${TTL_HOURS_CAP}]` });
  }
  if (label != null && (typeof label !== 'string' || label.length > LABEL_MAX_LEN)) {
    return res.status(400).json({ error: `label must be a string <= ${LABEL_MAX_LEN} chars` });
  }

  const code = ec.generateEnrollmentCode();
  const rec  = db.createEnrollmentCode({
    codeHash:    ec.hashEnrollmentCode(code),
    companyId:   company.id,
    companyName: company.name,
    label:       label || null,
    maxUses,
    expiresAt:   Date.now() + ttlHours * 3_600_000,
    createdBy:   req.user.id,
  });

  audit.log(req, 'enrollment_code_created',
    `id=${rec.id} companyId=${company.id} maxUses=${maxUses} ttlHours=${ttlHours}`);

  res.status(201).json({ code, record: publicView(rec) });
});

// GET /api/enrollment-codes — list all codes (no codeHash, computed status)
router.get('/', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => {
  res.json(db.listEnrollmentCodes().map(publicView));
});

// DELETE /api/enrollment-codes/:id — revoke a code
router.delete('/:id', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => {
  const ok = db.revokeEnrollmentCode(req.params.id);
  if (!ok) return res.status(404).json({ error: 'code not found' });
  audit.log(req, 'enrollment_code_revoked', `id=${req.params.id}`);
  res.json({ ok: true, id: req.params.id });
});

module.exports = router;
