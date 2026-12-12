const crypto = require('crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32, no I L O U

function _chars(n) {
  const bytes = crypto.randomBytes(n);
  let out = '';
  for (let i = 0; i < n; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

function generateEnrollmentCode() {
  return `GRY-${_chars(4)}-${_chars(4)}`;
}

function normalizeCode(raw) {
  return String(raw || '').replace(/\s+/g, '').toUpperCase();
}

function hashEnrollmentCode(code) {
  return crypto.createHash('sha256').update(normalizeCode(code)).digest('hex');
}

function validateCodeRecord(rec, now = Date.now()) {
  if (!rec) return { ok: false, reason: 'not_found' };
  if (rec.revoked) return { ok: false, reason: 'revoked' };
  if (now > rec.expiresAt) return { ok: false, reason: 'expired' };
  if (rec.usedCount >= rec.maxUses) return { ok: false, reason: 'exhausted' };
  return { ok: true };
}

module.exports = { generateEnrollmentCode, normalizeCode, hashEnrollmentCode, validateCodeRecord };
