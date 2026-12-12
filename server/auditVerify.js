const db = require('./db.js');
const auditAnchor = require('./auditAnchor.js');
const psrClient = require('./psrClient.js');
const provenance = require('./provenance.js');
const email = require('./email.js');

// Cooldown keyed BY REASON so two distinct tamper reasons inside the window are
// not both suppressed (a rewrite followed by a reset must both alarm).
const _lastAlarmAt = new Map(); // reason -> lastAlarmAt(ms)
const ALARM_COOLDOWN_MS = 30 * 60 * 1000;

function _tamper(reason, tamperAtSeq, source) {
  return { ok: false, reason, tamperAtSeq: tamperAtSeq ?? null, source, configured: true };
}

async function verifyAuditChainAnchored({ fireAlarm = true } = {}) {
  const keys = provenance.loadAuditKeys();
  if (keys.length === 0) return { ok: true, configured: false, reason: 'not configured', source: 'none', tamperAtSeq: null };

  // Internal consistency first.
  const internal = db.verifyAuditChain();
  if (!internal.ok) {
    const r = _tamper('internal chain broken', internal.brokenAtSeq, 'chain');
    if (fireAlarm) _maybeAlarm(r);
    return r;
  }

  // Authoritative anchors from PSR; degrade to local cache on failure.
  let anchors, source;
  try { anchors = await psrClient.getAuditAnchors(0); source = 'psr'; }
  catch { anchors = db.getAuditAnchors(0); source = 'local'; }

  // ── Witnessed-checkpoint verification (closes C1) ───────────────────────────
  // The chain + checkpoint are attacker-writable (DB_KEY). Trust anchors come
  // from PSR signatures only. Two rules:
  //   (i)  head-check EVERY sig-valid anchor ABOVE the checkpoint boundary D —
  //        anchors are ~5s dense, so a collapse below the top anchor cannot keep
  //        them all derivable without retaining the true contiguous suffix.
  //        Anchors <= D may be skipped ONLY because of rule (ii).
  //   (ii) the checkpoint itself must be PSR-WITNESSED (attested at creation
  //        time). Unattested -> quarantine (operator attests deliberately after
  //        inspection) — never a silent pass, and never auto-attested (a forged
  //        collapse would be self-blessed). See the design spec, "Why naive
  //        fixes fail".
  // Pointer: docs/superpowers/specs/2026-07-03-audit-anchoring-psr-golive-design.md

  // Loop 1 — signature-check EVERY anchor (a DB_KEY holder can't forge a PSR sig).
  const valid = [];
  for (const a of (anchors || [])) {
    const ok = provenance.verifyWithKeys({ seq: a.seq, headHash: a.headHash, ts: a.ts }, a.psrSig, a.keyId, keys);
    if (!ok) { const r = _tamper('forged anchor signature', a.seq, source); if (fireAlarm) _maybeAlarm(r); return r; }
    valid.push(a);
  }


  // Chain-shape rule: a legitimate chain contains AT MOST ONE checkpoint
  // entry, ALWAYS at index 0 (_checkpointAuditChain emits [checkpoint, ...kept]).
  // Extra/misplaced checkpoint markers are the only way to inject arbitrary
  // seq->hash claims into an internally-consistent chain (markers merely
  // self-hash-check + bridge): a DB_KEY holder who rewrites the chain to
  // [witnessed C0, forged markers at every anchored seq carrying the TRUE
  // public head hashes] would otherwise poison the derivability map below and
  // erase all history above the boundary while verify returns ok. Reject the
  // shape outright.
  const chain = db.getAuditChain();
  const cpIndexes = [];
  for (let i = 0; i < chain.length; i++) if (chain[i].type === 'checkpoint') cpIndexes.push(i);
  if (cpIndexes.length > 1 || (cpIndexes.length === 1 && cpIndexes[0] !== 0)) {
    const r = _tamper('illegitimate chain shape: unexpected checkpoint entries',
      chain[cpIndexes[cpIndexes.length - 1]].seq, source);
    if (fireAlarm) _maybeAlarm(r); return r;
  }

  // (i) all-anchors head-check above the boundary
  const cp = db.getCheckpointEntry();
  const D = cp ? cp.droppedThrough : -Infinity;
  const liveMax = db.getAuditHead()?.seq ?? 0;
  // Head-hash map from LIVE entries ONLY. Checkpoint droppedThrough->droppedHash
  // claims are deliberately EXCLUDED: anchors with seq <= D are skipped below,
  // so a legitimate chain never needs a checkpoint-sourced map entry — the only
  // party who benefits from one is an attacker forging markers that "explain"
  // anchored seqs (the map-poisoning vector; see the shape rule above).
  const headHashes = new Map();
  for (const e of chain) {
    if (e.type === 'checkpoint') continue;
    headHashes.set(e.seq, e.hash);
  }
  let checked = 0;
  for (const a of valid) {
    if (a.seq <= D) continue; // safe only because rule (ii) witnesses the boundary
    if (a.seq > liveMax) {
      const r = _tamper('truncation/reset: anchored seq beyond live head', a.seq, source);
      if (fireAlarm) _maybeAlarm(r); return r;
    }
    const h = headHashes.get(a.seq);
    if (h === undefined) {
      const r = _tamper('rewritten/collapsed: anchored head no longer derivable', a.seq, source);
      if (fireAlarm) _maybeAlarm(r); return r;
    }
    if (h !== a.headHash) {
      const r = _tamper('rewritten prefix: head-hash mismatch', a.seq, source);
      if (fireAlarm) _maybeAlarm(r); return r;
    }
    checked++;
  }

  // (ii) witnessed-checkpoint rule
  if (cp) {
    let atts, attSource;
    try { atts = await psrClient.getCheckpointAttestations(); attSource = 'psr'; }
    catch { atts = db.getCheckpointAttestations(); attSource = 'local'; }
    let witnessed = false;
    for (const t of (atts || [])) {
      const ok = provenance.verifyWithKeys(
        { droppedHash: t.droppedHash, droppedThrough: t.droppedThrough, kind: 'checkpoint', ts: t.ts },
        t.psrSig, t.keyId, keys);
      if (!ok) {
        // A bad sig SERVED BY PSR is evidence (PSR only returns what it signed).
        // A bad sig in the LOCAL cache on the degraded path is NOT: a DB_KEY
        // holder can plant garbage entries to force false 'forged attestation'
        // alarms whenever PSR is unreachable. Skip it — an unverifiable local
        // entry simply doesn't count as witnessed, and the quarantine rule
        // below still catches the unattested case.
        if (attSource === 'psr') {
          const r = _tamper('forged checkpoint attestation', t.droppedThrough, attSource);
          if (fireAlarm) _maybeAlarm(r); return r;
        }
        continue;
      }
      if (t.droppedThrough === cp.droppedThrough && t.droppedHash === cp.droppedHash) witnessed = true;
    }
    if (!witnessed) {
      const pending = auditAnchor.getPendingCheckpoint();
      const pendingMatches = pending && pending.droppedThrough === cp.droppedThrough && pending.droppedHash === cp.droppedHash;
      if (!pendingMatches) {
        const shape = valid.some(a => a.seq > D)
          ? 'anchors above the boundary derive cleanly (benign-crash shape)'
          : 'no anchors above the boundary (collapse-at-top shape)';
        const r = { ok: false, reason: 'checkpoint awaiting operator attestation',
                    tamperAtSeq: cp.droppedThrough, source: attSource, configured: true,
                    quarantine: true, shape };
        if (fireAlarm) _maybeAlarm(r);
        return r;
      }
    }
  }

  return { ok: true, configured: true, source, tamperAtSeq: null, reason: null, checked };
}

function _maybeAlarm(result) {
  const now = Date.now();
  const last = _lastAlarmAt.get(result.reason) || 0;
  if (now - last < ALARM_COOLDOWN_MS) return;
  _lastAlarmAt.set(result.reason, now);
  const subject = result.quarantine
    ? '[security] AUDIT CHECKPOINT AWAITING OPERATOR ATTESTATION'
    : `[security] AUDIT CHAIN TAMPER DETECTED — ${result.reason}`;
  const text = result.quarantine
    ? [
        'The audit chain contains a retention checkpoint PSR never witnessed.',
        '', `Boundary seq: ${result.tamperAtSeq}`, `Shape:        ${result.shape}`,
        '', 'Head-anchoring is HALTED until an operator attests it. If this follows a',
        'known crash/restart, inspect the chain (compare with R2 snapshots), then',
        'POST /api/audit/attest-checkpoint (admin+MFA). If not — treat as a',
        'forged-collapse attempt by a DB_KEY holder. — Greyline Monitor',
      ].join('\n')
    : [
        'The monitor audit hash-chain diverged from PSR-anchored history.',
        '', `Reason:  ${result.reason}`, `At seq:  ${result.tamperAtSeq}`, `Source:  ${result.source}`,
        '', 'This indicates the audit log was rewritten, truncated, or reset by a party',
        'holding DB_KEY. Investigate immediately. — Greyline Monitor',
      ].join('\n');
  Promise.resolve(email.sendSecurityAlert({ subject, text })).catch(() => {});
}

module.exports = { verifyAuditChainAnchored };
