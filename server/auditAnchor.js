// Async best-effort worker: anchors the audit head to PSR. NEVER throws into a
// caller and never blocks appendAuditEvent — PSR being down just defers anchoring.
const db = require('./db.js');
const psrClient = require('./psrClient.js');
const provenance = require('./provenance.js');

function isConfigured() {
  return provenance.loadAuditKeys().length > 0;
}

let _lastAnchoredSeq = 0;
let _timer = null;
let _debounce = null;

// In-memory pending slot: set ONLY by creation-time notifyCheckpoint() or the
// deliberate operator path. NEVER derived by scanning the store — a DB_KEY
// holder controls the store, and auto-attesting a store-found checkpoint would
// self-bless a forged collapse (design spec, "Why naive fixes fail").
let _pendingCheckpoint = null;

function getPendingCheckpoint() { return _pendingCheckpoint; }

function _hasValidAttestation(cp) {
  const keys = provenance.loadAuditKeys();
  return db.getCheckpointAttestations().some(a =>
    a.droppedThrough === cp.droppedThrough && a.droppedHash === cp.droppedHash &&
    provenance.verifyWithKeys(
      { droppedHash: a.droppedHash, droppedThrough: a.droppedThrough, kind: 'checkpoint', ts: a.ts },
      a.psrSig, a.keyId, keys));
}

async function _attest(cp) {
  const ts = new Date().toISOString();
  const signed = await psrClient.attestCheckpoint({ droppedThrough: cp.droppedThrough, droppedHash: cp.droppedHash, ts });
  if (signed && signed.droppedThrough === cp.droppedThrough && signed.droppedHash === cp.droppedHash) {
    db.recordCheckpointAttestation({ ...signed, ts });
    if (_pendingCheckpoint && _pendingCheckpoint.droppedThrough === cp.droppedThrough
        && _pendingCheckpoint.droppedHash === cp.droppedHash) _pendingCheckpoint = null;
    return true;
  }
  return false;
}

// Deliberate operator path (admin endpoint) — the ONLY sanctioned way to attest
// a checkpoint the process didn't witness being created.
async function attestCurrentCheckpoint() {
  const cp = db.getCheckpointEntry();
  if (!cp) throw new Error('no checkpoint in the audit chain');
  const ok = await _attest(cp);
  if (!ok) throw new Error('PSR attest response mismatched');
  return cp;
}

async function _anchorOnce() {
  if (!isConfigured()) return { skipped: 'unconfigured' };

  // Witnessed-checkpoint gate: attest-before-newer-heads.
  const cp = db.getCheckpointEntry();
  if (cp && !_hasValidAttestation(cp)) {
    const pendingMatches = _pendingCheckpoint
      && _pendingCheckpoint.droppedThrough === cp.droppedThrough
      && _pendingCheckpoint.droppedHash === cp.droppedHash;
    if (!pendingMatches) return { skipped: 'checkpoint-quarantine' }; // never auto-attest
    try {
      const ok = await _attest(cp);
      if (!ok) return { anchored: false, reason: 'checkpoint-attest-mismatched-response' };
    } catch (e) {
      console.warn('[audit-anchor] checkpoint attest failed (will retry):', e.message);
      return { anchored: false, reason: 'checkpoint-attest-failed: ' + e.message };
    }
  }

  const head = db.getAuditHead();
  if (!head) return { skipped: 'empty' };
  if (head.seq <= _lastAnchoredSeq) return { skipped: 'up-to-date' };
  try {
    // Persist the EXACT ts we signed over, independent of PSR's echo — PSR may
    // omit ts in its response, but the anchor must store the ts covered by the
    // signature or verify's canonicalization won't match.
    const ts = new Date().toISOString();
    const signed = await psrClient.anchorAuditHead({ seq: head.seq, headHash: head.hash, ts });
    if (signed && signed.seq === head.seq && signed.headHash === head.hash) {
      db.recordAuditAnchor({ ...signed, ts });
      _lastAnchoredSeq = head.seq;
      return { anchored: true, seq: head.seq };
    }
    return { anchored: false, reason: 'mismatched-response' };
  } catch (e) {
    console.warn('[audit-anchor] PSR anchor failed (will retry):', e.message);
    return { anchored: false, reason: e.message };
  }
}

function _tickForTests() { return _anchorOnce(); }

function notifyAppend() {
  if (!isConfigured() || _debounce) return;
  _debounce = setTimeout(() => { _debounce = null; _anchorOnce(); }, 250);
  if (_debounce.unref) _debounce.unref();
}

function start() {
  if (!isConfigured() || _timer) return;
  const n = parseInt(process.env.AUDIT_ANCHOR_INTERVAL_MS, 10);
  const interval = Number.isFinite(n) && n > 0 ? n : 5000;
  _timer = setInterval(() => { _anchorOnce(); }, interval);
  if (_timer.unref) _timer.unref();
}

function notifyCheckpoint() {
  const cp = db.getCheckpointEntry();
  if (cp) _pendingCheckpoint = cp;
}

module.exports = { start, notifyAppend, notifyCheckpoint, getPendingCheckpoint, attestCurrentCheckpoint, isConfigured, _tickForTests };
