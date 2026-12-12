// Dependency-free TOTP (RFC 6238) + base32 (RFC 4648), using Node's crypto.
// Used for operator MFA. SHA-1, 6 digits, 30s step (the authenticator-app standard).
const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += B32[(value << (5 - bits)) & 31];
  }
  return out;
}

function base32Decode(str) {
  const clean = str.toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error(`invalid base32 char: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// HMAC-based one-time password for a given 8-byte counter.
function hotp(keyBuf, counter) {
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', keyBuf).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, '0');
}

function totp(secret, t = Date.now() / 1000, step = 30) {
  const counter = Math.floor(t / step);
  return hotp(base32Decode(secret), counter);
}

// Constant-time-ish compare of two equal-length 6-digit strings.
function _eq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function verifyTotp(secret, code, { t = Date.now() / 1000, window = 1, step = 30 } = {}) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
  const counter = Math.floor(t / step);
  const keyBuf = base32Decode(secret);
  for (let i = -window; i <= window; i += 1) {
    if (_eq(hotp(keyBuf, counter + i), code)) return true;
  }
  return false;
}

// Single-use enforcement. A valid TOTP code stays acceptable for the whole
// ±window validity period, so without consumption tracking a captured code can
// be replayed within ~90s to bypass MFA. We reserve a (userId, code) tuple once
// it succeeds, until it can no longer be valid, and reject any replay in between.
const _consumedCodes = new Map(); // `${userId}:${code}` -> expiresAtMs

function _sweepConsumed(nowMs) {
  for (const [key, exp] of _consumedCodes) {
    if (exp <= nowMs) _consumedCodes.delete(key);
  }
}

// Verify a TOTP code for a specific user AND atomically consume it. Returns
// false if the code is invalid or was already used by this user within its
// validity window. Use this on the authentication path; verifyTotp remains the
// stateless primitive for enrollment/disable flows.
function consumeTotp(userId, secret, code, { t = Date.now() / 1000, window = 1, step = 30 } = {}) {
  if (!verifyTotp(secret, code, { t, window, step })) return false;
  const nowMs = t * 1000;
  _sweepConsumed(nowMs);
  const key = `${userId}:${code}`;
  if (_consumedCodes.has(key)) return false; // replay within the validity window
  // Reserve for the code's full remaining validity. A code for counter K is
  // accepted while the current counter is in [K-window, K+window]; the worst case
  // (a K=C+window code consumed at the very start of step C) stays valid for
  // (2*window + 1) steps. Reserving any less leaves a replay gap at the tail.
  _consumedCodes.set(key, nowMs + (2 * window + 1) * step * 1000);
  return true;
}

function generateSecret(bytes = 20) {
  return base32Encode(crypto.randomBytes(bytes));
}

function otpauthUrl(secret, { label, issuer }) {
  const iss = encodeURIComponent(issuer);
  const lbl = encodeURIComponent(label);
  return `otpauth://totp/${iss}:${lbl}?secret=${secret}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}

module.exports = { base32Encode, base32Decode, hotp, totp, verifyTotp, consumeTotp, generateSecret, otpauthUrl };
