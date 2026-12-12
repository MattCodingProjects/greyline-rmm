const bcrypt = require('bcrypt');
const crypto = require('crypto');

const BCRYPT_COST = 12;
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000; // 12h
const sessions = new Map(); // sessionId -> { userId, expiresAt }

function hashPassword(plain) {
  return bcrypt.hash(plain, BCRYPT_COST);
}

function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

// A valid bcrypt hash (cost-matched) compared against when an account doesn't exist, so
// the login path always pays exactly one bcrypt regardless of whether the email is real.
// Prevents the timing oracle that let an attacker enumerate valid accounts (pentest F2).
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('greyline-constant-time-dummy', BCRYPT_COST);

// Constant-time login check: ALWAYS runs one bcrypt (against the dummy hash when the
// account is absent). Returns true only for a real account whose password matches.
async function verifyLoginPassword(plain, passwordHashOrNull) {
  const ok = await verifyPassword(plain, passwordHashOrNull || DUMMY_PASSWORD_HASH);
  return Boolean(passwordHashOrNull) && ok;
}

function createSession(userId, ttlMs = DEFAULT_TTL_MS) {
  const sessionId = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + ttlMs;
  sessions.set(sessionId, { userId, expiresAt });
  return { sessionId, expiresAt };
}

function getSession(sessionId) {
  const s = sessions.get(sessionId);
  if (!s) return undefined;
  if (s.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return undefined;
  }
  return s;
}

function destroySession(sessionId) {
  sessions.delete(sessionId);
}

// Constant-time string comparison for long-lived shared secrets (AGENT_KEY,
// bootstrap key). Length-guards first (length itself isn't secret-leaking here),
// then crypto.timingSafeEqual on equal-length buffers. Non-string / mismatched
// inputs return false without leaking timing on the comparison itself.
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// Dual-key acceptance for the shared agent bootstrap key. Accepts the current
// AGENT_KEY and, during a rotation window, an optional AGENT_KEY_NEXT — so operators
// can set the next key, rebuild + redistribute agent exes at their own pace (agents
// on the old key keep working), then promote NEXT to AGENT_KEY and drop the old one,
// with no hard fleet cutover. Reads env at call time (a rotation needs no code change,
// only env + restart). Every configured key is compared (safeEqual is constant-time);
// blank/unset keys are ignored so an empty AGENT_KEY_NEXT can't become a wildcard.
function matchesAgentKey(candidate) {
  let ok = false;
  for (const k of [process.env.AGENT_KEY, process.env.AGENT_KEY_NEXT]) {
    if (typeof k === 'string' && k.length > 0 && safeEqual(candidate, k)) ok = true;
  }
  return ok;
}

function generateAgentToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashAgentToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// ── MFA: short-lived login challenges (password OK, awaiting a TOTP/backup code) ──
const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 min
const mfaChallenges = new Map(); // token -> { userId, expiresAt }

function createMfaChallenge(userId, ttlMs = MFA_CHALLENGE_TTL_MS) {
  const token = crypto.randomBytes(32).toString('hex');
  mfaChallenges.set(token, { userId, expiresAt: Date.now() + ttlMs });
  return token;
}

// Single-use: returns userId then invalidates, or null if missing/expired.
function consumeMfaChallenge(token) {
  const c = mfaChallenges.get(token);
  if (!c) return null;
  mfaChallenges.delete(token);
  if (c.expiresAt <= Date.now()) return null;
  return c.userId;
}

// ── MFA: backup recovery codes ──
function genBackupCodes(n = 10) {
  return Array.from({ length: n }, () => crypto.randomBytes(5).toString('hex')); // 10 hex chars each
}

function hashBackupCode(code) {
  return crypto.createHash('sha256').update(code).digest('hex');
}

module.exports = {
  hashPassword, verifyPassword, verifyLoginPassword, createSession, getSession, destroySession,
  generateAgentToken, hashAgentToken, safeEqual, matchesAgentKey,
  createMfaChallenge, consumeMfaChallenge, genBackupCodes, hashBackupCode,
};
