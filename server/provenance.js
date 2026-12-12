const crypto = require('crypto');

// Deterministic JSON: recursively sorted keys, compact separators, raw UTF-8.
// Must match the Python agent/PSR canonicalizer byte-for-byte.
function canonicalize(value) {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') {
    return Object.keys(v).sort().reduce((acc, k) => { acc[k] = sortDeep(v[k]); return acc; }, {});
  }
  return v;
}

function loadPublicKeys() {
  const raw = process.env.PSR_PROVENANCE_KEYS;
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter(k => k && k.keyId && k.pub) : [];
  } catch { return []; }
}

const currentPublicKeys = loadPublicKeys;

// Chatbot (WhatsApp helpdesk) is a server-side automated signer like PSR, but a
// distinct principal with its own env-configured key set so audit attribution
// and key rotation stay separate. Same JSON shape: [{keyId, pub(base64url)}].
function loadChatbotKeys() {
  const raw = process.env.CHATBOT_PROVENANCE_KEYS;
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter(k => k && k.keyId && k.pub) : [];
  } catch { return []; }
}

const currentChatbotKeys = loadChatbotKeys;

// PSR audit-anchor key set — the PSR-side key(s) used to co-sign audit-chain
// head anchors (Task 3+). Same JSON shape: [{keyId, pub(base64url)}]. Absence
// of this env var keeps the anchor worker fully inert.
function loadAuditKeys() {
  const raw = process.env.PSR_AUDIT_KEYS;
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter(k => k && k.keyId && k.pub) : [];
  } catch { return []; }
}

const currentAuditKeys = loadAuditKeys;

function _keyObject(pubB64url) {
  return crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pubB64url }, format: 'jwk' });
}

// Verify sig (base64) over canonicalize(envelope) against an explicit key list.
function verifyWithKeys(envelope, sigB64, keyId, keys) {
  const key = (keys || []).find(k => k.keyId === keyId);
  if (!key) return false;
  try {
    return crypto.verify(null, Buffer.from(canonicalize(envelope), 'utf8'), _keyObject(key.pub), Buffer.from(sigB64, 'base64'));
  } catch { return false; }
}

// PSR-path convenience: verify against the env-configured PSR public keys.
function verify(envelope, sigB64, keyId) {
  return verifyWithKeys(envelope, sigB64, keyId, loadPublicKeys());
}

module.exports = { canonicalize, loadPublicKeys, currentPublicKeys, loadChatbotKeys, currentChatbotKeys, loadAuditKeys, currentAuditKeys, verify, verifyWithKeys };
