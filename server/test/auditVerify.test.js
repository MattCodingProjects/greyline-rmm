import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import golden from './fixtures/audit_anchor_golden.json';

let db, psrClient, verify, provenance, email;
function signAnchor(priv, keyId, { seq, headHash, ts }) {
  const canon = provenance.canonicalize({ seq, headHash, ts });
  const psrSig = crypto.sign(null, Buffer.from(canon, 'utf8'), priv).toString('base64');
  return { seq, headHash, ts, psrSig, keyId, anchoredAt: 1 };
}
function signCp(priv, keyId, { droppedThrough, droppedHash, ts }) {
  const canon = provenance.canonicalize({ droppedHash, droppedThrough, kind: 'checkpoint', ts });
  const psrSig = crypto.sign(null, Buffer.from(canon, 'utf8'), priv).toString('base64');
  return { droppedThrough, droppedHash, ts, psrSig, keyId, anchoredAt: 'a' };
}

let priv, pubX;
beforeEach(() => {
  const kp = crypto.generateKeyPairSync('ed25519');
  priv = kp.privateKey; pubX = kp.publicKey.export({ format: 'jwk' }).x;
  process.env.PSR_AUDIT_KEYS = JSON.stringify([{ keyId: 'k1', pub: pubX }]);
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
  process.env.DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-averify-')), 'greyline.json');
  process.env.DB_KEY = 'test-key-averify'; process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../psrClient.js', '../provenance.js', '../auditVerify.js', '../email.js', '../auditAnchor.js']) { try { delete require.cache[require.resolve(m)]; } catch {} }
  db = require('../db.js'); db._resetForTests();
  psrClient = require('../psrClient.js');
  provenance = require('../provenance.js');
  email = require('../email.js');
  verify = require('../auditVerify.js');
});

it('passes an honest chain whose head PSR anchored', async () => {
  const e1 = db.appendAuditEvent('t', 'a', {});
  const e2 = db.appendAuditEvent('t', 'a', {});
  const anchor = signAnchor(priv, 'k1', { seq: e2.seq, headHash: e2.hash, ts: 't' });
  vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([anchor]);
  const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
  expect(r.ok).toBe(true); expect(r.source).toBe('psr');
});

it('detects a rewritten prefix (anchored headHash != live head-hash-at-seq)', async () => {
  const e1 = db.appendAuditEvent('t', 'a', {});
  const e2 = db.appendAuditEvent('t', 'a', {});
  // PSR anchored the ORIGINAL head; now the chain is rewritten so seq e2 hashes differently.
  const forgedAnchor = signAnchor(priv, 'k1', { seq: e2.seq, headHash: 'DIFFERENT'.padEnd(64, '0'), ts: 't' });
  vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([forgedAnchor]);
  const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
  expect(r.ok).toBe(false); expect(r.tamperAtSeq).toBe(e2.seq); expect(r.reason).toMatch(/rewrit|mismatch/i);
});

it('detects truncation/reset (anchored seq beyond live max)', async () => {
  const e1 = db.appendAuditEvent('t', 'a', {});
  const anchor = signAnchor(priv, 'k1', { seq: 9999, headHash: 'aa'.padEnd(64, '0'), ts: 't' });
  vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([anchor]);
  const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
  expect(r.ok).toBe(false); expect(r.reason).toMatch(/trunc|reset/i);
});

it('detects a forged anchor (bad PSR signature)', async () => {
  const e1 = db.appendAuditEvent('t', 'a', {});
  const bad = { seq: e1.seq, headHash: e1.hash, ts: 't', psrSig: Buffer.from('nope').toString('base64'), keyId: 'k1', anchoredAt: 1 };
  vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([bad]);
  const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
  expect(r.ok).toBe(false); expect(r.reason).toMatch(/sig/i);
});

it('C1: rejects a forged single-checkpoint chain that inflates liveMax/boundary to skip every real anchor', async () => {
  // Build a real chain and let PSR anchor its real head at seq M.
  const e1 = db.appendAuditEvent('t', 'a', {});
  const e2 = db.appendAuditEvent('t', 'a', {});
  const M = e2.seq;
  const anchor = signAnchor(priv, 'k1', { seq: M, headHash: e2.hash, ts: 't' });
  vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([anchor]);

  // Attacker (DB_KEY holder) collapses the chain to ONE forged checkpoint at
  // seq M+1 with an arbitrary droppedHash. This inflates getAuditHead()/boundary
  // so the OLD per-anchor "legitimately dropped, skip" branch erased all history.
  const forgedCheckpoint = {
    seq: M + 1, ts: 't', type: 'checkpoint', actor: 'system',
    payload: { droppedThrough: M + 1, droppedHash: 'de'.padEnd(64, '0'), droppedCount: 1 },
    prevHash: 'GENESIS',
  };
  forgedCheckpoint.hash = db._hashAuditEntryForTests(forgedCheckpoint);
  db._setAuditChainForTests([forgedCheckpoint]);
  // Sanity: the forged chain is internally consistent (passes verifyAuditChain).
  expect(db.verifyAuditChain().ok).toBe(true);

  const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
  expect(r.ok).toBe(false);
  // Under the all-anchors + witnessed-checkpoint rules, this forged collapse
  // no longer trips the (removed) single-top-anchor logic: the real anchor at
  // M sits at/below the forged boundary D=M+1, so it's skipped by rule (i) —
  // safe ONLY because rule (ii) now requires the checkpoint itself to be
  // PSR-witnessed. It never was, so this lands in quarantine instead.
  expect(r.reason).toMatch(/derivable|mismatch|attestation/i);
  expect(r.tamperAtSeq).toBe(M + 1);
});

it('is inert (ok, configured:false) when PSR_AUDIT_KEYS is unset', async () => {
  delete process.env.PSR_AUDIT_KEYS;
  delete require.cache[require.resolve('../auditVerify.js')];
  const v = require('../auditVerify.js');
  db.appendAuditEvent('t', 'a', {});
  const r = await v.verifyAuditChainAnchored({ fireAlarm: false });
  expect(r.ok).toBe(true); expect(r.configured).toBe(false);
});

it('falls back to local cache (degraded) when PSR fetch fails, and fires the alarm on tamper', async () => {
  const e1 = db.appendAuditEvent('t', 'a', {});
  const forged = signAnchor(priv, 'k1', { seq: e1.seq, headHash: 'ff'.padEnd(64, '0'), ts: 't' });
  db.recordAuditAnchor(forged);
  vi.spyOn(psrClient, 'getAuditAnchors').mockRejectedValue(new Error('psr down'));
  const alarm = vi.spyOn(email, 'sendSecurityAlert').mockResolvedValue();
  const r = await verify.verifyAuditChainAnchored({ fireAlarm: true });
  expect(r.source).toBe('local'); expect(r.ok).toBe(false);
  expect(alarm).toHaveBeenCalled();
});

it('golden canonical vector for {seq,headHash,ts}', () => {
  expect(provenance.canonicalize({ seq: 42, headHash: 'ab12cd', ts: '2026-07-02T00:00:00.000Z' }))
    .toBe('{"headHash":"ab12cd","seq":42,"ts":"2026-07-02T00:00:00.000Z"}');
});


describe('cross-repo golden vectors', () => {
  it('canonical forms and signatures match the PSR-generated fixture', () => {
    const h = golden.head;
    expect(provenance.canonicalize({ seq: h.seq, headHash: h.headHash, ts: h.ts })).toBe(h.canonical);
    const keys = [{ keyId: golden.keyId, pub: golden.pubB64url }];
    expect(provenance.verifyWithKeys({ seq: h.seq, headHash: h.headHash, ts: h.ts }, h.psrSig, golden.keyId, keys)).toBe(true);
    const c = golden.checkpoint;
    expect(provenance.canonicalize({ droppedHash: c.droppedHash, droppedThrough: c.droppedThrough, kind: 'checkpoint', ts: c.ts })).toBe(c.canonical);
    expect(provenance.verifyWithKeys({ droppedHash: c.droppedHash, droppedThrough: c.droppedThrough, kind: 'checkpoint', ts: c.ts }, c.psrSig, golden.keyId, keys)).toBe(true);
    // domain separation: the head-shaped envelope must NOT verify with the checkpoint sig
    expect(provenance.verifyWithKeys({ seq: c.droppedThrough, headHash: c.droppedHash, ts: c.ts }, c.psrSig, golden.keyId, keys)).toBe(false);
  });
});

describe('all-anchors head-check + witnessed checkpoints', () => {
  // Builds: real chain of n events, PSR anchors at every head, then checkpoint.
  function buildAnchoredChain(n) {
    const anchors = [];
    for (let i = 0; i < n; i++) {
      const e = db.appendAuditEvent('t', 'a', {});
      anchors.push(signAnchor(priv, 'k1', { seq: e.seq, headHash: e.hash, ts: 't' + e.seq }));
    }
    return anchors;
  }

  it('C1(a): forged collapse BELOW the top anchor (keeping the true head entry) is tamper', async () => {
    const anchors = buildAnchoredChain(4);
    const chain = db.getAuditChain();
    const head = chain[chain.length - 1];
    const prev = chain[chain.length - 2];
    // Collapse: forged checkpoint at droppedThrough = head.seq - 1 with the TRUE
    // prior hash, retaining only the true head entry. The OLD top-anchor-only
    // check passed this; intermediate anchors now catch it.
    db._setAuditChainForTests([
      { seq: prev.seq, ts: 'x', type: 'checkpoint', actor: 'system',
        payload: { droppedThrough: prev.seq, droppedHash: prev.hash, droppedCount: prev.seq }, prevHash: db._genesisForTests() },
      head,
    ].map(e => e.type === 'checkpoint' ? { ...e, hash: db._hashAuditEntryForTests(e) } : e));
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue(anchors);
    vi.spyOn(psrClient, 'getCheckpointAttestations').mockResolvedValue([]);
    const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
    expect(r.ok).toBe(false);
    // D lands exactly at the collapse boundary (droppedThrough === prev.seq), so
    // rule (i) skips the only anchor <= D by design — the retained head anchor
    // (the sole one > D) still derives cleanly. This shape is caught ONLY by the
    // witnessed-checkpoint rule (ii): the forged checkpoint was never attested.
    expect(r.reason).toMatch(/derivable|mismatch|attestation/i);
  });

  it('C1(b): forged collapse AT the top anchor lands in quarantine, never ok', async () => {
    const anchors = buildAnchoredChain(3);
    const chain = db.getAuditChain();
    const head = chain[chain.length - 1];
    const cp = { seq: head.seq, ts: 'x', type: 'checkpoint', actor: 'system',
      payload: { droppedThrough: head.seq, droppedHash: head.hash, droppedCount: head.seq }, prevHash: db._genesisForTests() };
    db._setAuditChainForTests([{ ...cp, hash: db._hashAuditEntryForTests(cp) }]);
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue(anchors);
    vi.spyOn(psrClient, 'getCheckpointAttestations').mockResolvedValue([]);
    const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('checkpoint awaiting operator attestation');
    expect(r.quarantine).toBe(true);
  });

  it('a witnessed (PSR-attested) legit checkpoint verifies ok', async () => {
    const anchors = buildAnchoredChain(4);
    db._checkpointForTests();
    const cp = db.getCheckpointEntry();
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue(anchors);
    vi.spyOn(psrClient, 'getCheckpointAttestations').mockResolvedValue([signCp(priv, 'k1', { ...cp, ts: 'tc' })]);
    const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
    expect(r.ok).toBe(true);
  });

  it('a forged attestation signature is tamper', async () => {
    buildAnchoredChain(2);
    db._checkpointForTests();
    const cp = db.getCheckpointEntry();
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([]);
    vi.spyOn(psrClient, 'getCheckpointAttestations').mockResolvedValue([
      { ...cp, ts: 'tc', psrSig: Buffer.from('nope').toString('base64'), keyId: 'k1', anchoredAt: 'a' }]);
    const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/forged checkpoint attestation/i);
  });

  it('an unattested checkpoint with a live in-memory pending slot is transient-ok', async () => {
    buildAnchoredChain(2);
    db._checkpointForTests();
    const anchor = require('../auditAnchor.js');
    anchor.notifyCheckpoint();
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([]);
    vi.spyOn(psrClient, 'getCheckpointAttestations').mockResolvedValue([]);
    const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
    expect(r.ok).toBe(true);
  });

  it('an intermediate (non-top) anchor mismatch is tamper (all-anchors rule)', async () => {
    const anchors = buildAnchoredChain(3);
    anchors[1] = signAnchor(priv, 'k1', { seq: anchors[1].seq, headHash: 'ee'.repeat(32), ts: 'tX' });
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue(anchors);
    const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
    expect(r.ok).toBe(false);
    expect(r.tamperAtSeq).toBe(anchors[1].seq);
  });

  it('quarantine fires the alarm through the security-email path', async () => {
    buildAnchoredChain(2);
    const chain = db.getAuditChain();
    const head = chain[chain.length - 1];
    const cp = { seq: head.seq, ts: 'x', type: 'checkpoint', actor: 'system',
      payload: { droppedThrough: head.seq, droppedHash: head.hash, droppedCount: head.seq }, prevHash: db._genesisForTests() };
    // Forge directly (not via _checkpointForTests, which nudges an in-memory
    // pending slot and would make this transient-ok instead of quarantined).
    db._setAuditChainForTests([{ ...cp, hash: db._hashAuditEntryForTests(cp) }]);
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([]);
    vi.spyOn(psrClient, 'getCheckpointAttestations').mockResolvedValue([]);
    const mail = vi.spyOn(email, 'sendSecurityAlert').mockResolvedValue();
    await verify.verifyAuditChainAnchored({ fireAlarm: true });
    expect(mail).toHaveBeenCalled();
    expect(mail.mock.calls[0][0].subject).toMatch(/ATTESTATION/i);
  });
});

describe('fix round: multi-checkpoint map poisoning + degraded attestation path', () => {
  function appendAnchored(n) {
    const anchors = [];
    for (let i = 0; i < n; i++) {
      const e = db.appendAuditEvent('t', 'a', {});
      anchors.push(signAnchor(priv, 'k1', { seq: e.seq, headHash: e.hash, ts: 't' + e.seq }));
    }
    return anchors;
  }
  function forgeCp(seq, hash) {
    const f = { seq, ts: 'x', type: 'checkpoint', actor: 'system',
      payload: { droppedThrough: seq, droppedHash: hash, droppedCount: 1 }, prevHash: db._genesisForTests() };
    return { ...f, hash: db._hashAuditEntryForTests(f) };
  }

  it('EXPLOIT: forged checkpoint markers carrying TRUE head hashes after a witnessed C0 are shape-tamper', async () => {
    // Steady state: real chain of 4, PSR-anchored at every head, genuine
    // witnessed checkpoint C0 present.
    const anchors = appendAnchored(4);
    db._checkpointForTests(); // C0 (droppedThrough = 2); chain = [C0, e3, e4]
    const before = db.getAuditChain().map(e => ({ ...e }));
    const c0 = before[0];
    const e3 = before[1];
    const e4 = before[2];
    const cp = db.getCheckpointEntry();
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue(anchors);
    vi.spyOn(psrClient, 'getCheckpointAttestations').mockResolvedValue([signCp(priv, 'k1', { ...cp, ts: 'tc' })]);
    // Attacker rewrite (DB_KEY): keep witnessed C0, replace all live entries
    // with forged checkpoint markers carrying the TRUE (public, from the anchor
    // list) head hashes at every anchored seq above the boundary.
    db._setAuditChainForTests([c0, forgeCp(e3.seq, e3.hash), forgeCp(e4.seq, e4.hash)]);
    // The rewrite is internally consistent — the pre-fix code returned ok:true here.
    expect(db.verifyAuditChain().ok).toBe(true);
    const mail = vi.spyOn(email, 'sendSecurityAlert').mockResolvedValue();
    const r = await verify.verifyAuditChainAnchored({ fireAlarm: true });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/shape|unexpected checkpoint/i);
    expect(mail).toHaveBeenCalled();
    expect(mail.mock.calls[0][0].subject).toMatch(/TAMPER/i);
  });

  it('a checkpoint entry at a non-zero index is shape-tamper', async () => {
    const e1 = db.appendAuditEvent('t', 'a', {});
    const e2 = db.appendAuditEvent('t', 'a', {});
    db._setAuditChainForTests([{ ...e1 }, forgeCp(e2.seq + 1, e2.hash)]);
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([]);
    vi.spyOn(psrClient, 'getCheckpointAttestations').mockResolvedValue([]);
    const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/shape|unexpected checkpoint/i);
  });

  it('degraded path: a forged-sig attestation in the LOCAL cache is skipped (quarantine, not tamper)', async () => {
    db.appendAuditEvent('t', 'a', {});
    const e2 = db.appendAuditEvent('t', 'a', {});
    const cpE = { seq: e2.seq, ts: 'x', type: 'checkpoint', actor: 'system',
      payload: { droppedThrough: e2.seq, droppedHash: e2.hash, droppedCount: e2.seq }, prevHash: db._genesisForTests() };
    db._setAuditChainForTests([{ ...cpE, hash: db._hashAuditEntryForTests(cpE) }]);
    // Attacker-written garbage attestation in the local cache; PSR unreachable.
    db.recordCheckpointAttestation({ droppedThrough: e2.seq, droppedHash: e2.hash, ts: 'tc',
      psrSig: Buffer.from('nope').toString('base64'), keyId: 'k1', anchoredAt: 'a' });
    vi.spyOn(psrClient, 'getAuditAnchors').mockResolvedValue([]);
    vi.spyOn(psrClient, 'getCheckpointAttestations').mockRejectedValue(new Error('psr down'));
    const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('checkpoint awaiting operator attestation');
    expect(r.quarantine).toBe(true);
  });

  // NOTE: the PSR-sourced counterpart ("a forged attestation signature is
  // tamper", above) already covers the source:'psr' branch — a bad sig served
  // by PSR itself remains immediate tamper.
});
