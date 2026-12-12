import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Helper: PSR-signed checkpoint attestation over the domain-separated envelope.
function signCp(priv, keyId, { droppedThrough, droppedHash, ts }) {
  const canon = provenance.canonicalize({ droppedHash, droppedThrough, kind: 'checkpoint', ts });
  const psrSig = crypto.sign(null, Buffer.from(canon, 'utf8'), priv).toString('base64');
  return { droppedThrough, droppedHash, ts, psrSig, keyId, anchoredAt: 'a' };
}

let worker, anchor, db, psrClient, provenance;
let priv, pubX;
beforeEach(() => {
  const kp = crypto.generateKeyPairSync('ed25519');
  priv = kp.privateKey; pubX = kp.publicKey.export({ format: 'jwk' }).x;
  process.env.PSR_AUDIT_KEYS = JSON.stringify([{ keyId: 'k1', pub: pubX }]);
  for (const m of ['../db.js', '../psrClient.js', '../provenance.js', '../auditAnchor.js']) { try { delete require.cache[require.resolve(m)]; } catch {} }
  // isolate DB
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
  process.env.DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-anchor-')), 'greyline.json');
  process.env.DB_KEY = 'test-key-anchor'; process.env.NODE_ENV = 'test';
  db = require('../db.js'); db._resetForTests();
  psrClient = require('../psrClient.js');
  provenance = require('../provenance.js');
  worker = require('../auditAnchor.js');
  anchor = worker;
});

it('anchors the current head to PSR and caches the returned signature', async () => {
  const e = db.appendAuditEvent('t', 'a', {});
  vi.spyOn(psrClient, 'anchorAuditHead').mockResolvedValue({ seq: e.seq, headHash: e.hash, ts: 't', psrSig: 'sig', keyId: 'k1', anchoredAt: 1 });
  const summary = await worker._tickForTests();
  expect(psrClient.anchorAuditHead).toHaveBeenCalledWith(expect.objectContaining({ seq: e.seq, headHash: e.hash }));
  expect(summary.anchored).toBe(true);
  expect(db.getAuditAnchors().map(a => a.seq)).toEqual([e.seq]);
});

it('self-stores the ts it signed over even if PSR omits ts in the response', async () => {
  const e = db.appendAuditEvent('t', 'a', {});
  let sentTs;
  vi.spyOn(psrClient, 'anchorAuditHead').mockImplementation(async ({ ts }) => {
    sentTs = ts;
    return { seq: e.seq, headHash: e.hash, psrSig: 'sig', keyId: 'k1', anchoredAt: 1 }; // NO ts echoed
  });
  await worker._tickForTests();
  const cached = db.getAuditAnchors();
  expect(cached).toHaveLength(1);
  expect(cached[0].ts).toBeTruthy();
  expect(cached[0].ts).toBe(sentTs); // exact ts the worker signed over, not the (absent) echo
});

it('is best-effort: a PSR error is swallowed (no throw), nothing cached', async () => {
  db.appendAuditEvent('t', 'a', {});
  vi.spyOn(psrClient, 'anchorAuditHead').mockRejectedValue(new Error('psr down'));
  await expect(worker._tickForTests()).resolves.toBeTruthy(); // does not throw
  expect(db.getAuditAnchors()).toEqual([]);
});

it('does not re-anchor a head already anchored', async () => {
  const e = db.appendAuditEvent('t', 'a', {});
  const spy = vi.spyOn(psrClient, 'anchorAuditHead').mockResolvedValue({ seq: e.seq, headHash: e.hash, ts: 't', psrSig: 's', keyId: 'k1', anchoredAt: 1 });
  await worker._tickForTests();
  await worker._tickForTests(); // head unchanged
  expect(spy).toHaveBeenCalledTimes(1);
});

it('is inert when PSR_AUDIT_KEYS is unset', async () => {
  delete process.env.PSR_AUDIT_KEYS;
  delete require.cache[require.resolve('../auditAnchor.js')];
  const w = require('../auditAnchor.js');
  db.appendAuditEvent('t', 'a', {});
  const spy = vi.spyOn(psrClient, 'anchorAuditHead');
  const summary = await w._tickForTests();
  expect(summary.skipped).toBe('unconfigured');
  expect(spy).not.toHaveBeenCalled();
});

describe('checkpoint attestation store (db)', () => {
  it('getCheckpointEntry returns null with no checkpoint, then the boundary pair', () => {
    // Two appends: _checkpointForTests no-ops below 2 entries (kept must never
    // be empty or the chain bridge breaks on the next append).
    db.appendAuditEvent('t', 'a', {});
    db.appendAuditEvent('t', 'a', {});
    expect(db.getCheckpointEntry()).toBeNull();
    db._checkpointForTests();               // helper added this task (see Step 3)
    const cp = db.getCheckpointEntry();
    expect(cp).toEqual({ droppedThrough: expect.any(Number), droppedHash: expect.any(String) });
    // the surviving chain must still verify, both now and after another append
    db.appendAuditEvent('t', 'a', {});
    expect(db.verifyAuditChain().ok).toBe(true);
  });

  it('recordCheckpointAttestation is append-only, deduped, and persisted', () => {
    const att = { droppedThrough: 3, droppedHash: 'cd'.repeat(32), ts: 't', psrSig: 's', keyId: 'k', anchoredAt: 'a' };
    db.recordCheckpointAttestation(att);
    db.recordCheckpointAttestation(att);    // dedup
    expect(db.getCheckpointAttestations()).toHaveLength(1);
    expect(db.getCheckpointAttestations()[0].psrSig).toBe('s');
  });

  it('creating a checkpoint nudges auditAnchor.notifyCheckpoint', () => {
    // NOTE: deviates from the literal brief (which looped AUDIT_CHAIN_MAX+1
    // real appendAuditEvent calls) — that loop took ~26s locally (each append
    // save()s to a tmp file), over the plan's ~10s budget. The plan authorizes
    // moving the nudge into _checkpointAuditChain itself (equivalent behavior,
    // since _checkpointAuditChain is the sole checkpoint-creation path reached
    // both by the real threshold trigger and by _checkpointForTests) and
    // testing via _checkpointForTests() + spy instead.
    const anchor = require('../auditAnchor.js');
    const spy = vi.spyOn(anchor, 'notifyCheckpoint');
    db.appendAuditEvent('t', 'a', {});
    db.appendAuditEvent('t', 'a', {}); // _checkpointForTests no-ops below 2 entries
    db._checkpointForTests();
    expect(spy).toHaveBeenCalled();
    expect(db.getCheckpointEntry()).not.toBeNull();
  });
});

describe('psrClient checkpoint calls', () => {
  it('attestCheckpoint POSTs /audit/checkpoint and getCheckpointAttestations GETs /audit/checkpoints', async () => {
    process.env.PSR_BASE_URL = 'http://psr.test';
    process.env.PSR_AUDIT_API_KEY = 'k';
    const calls = [];
    vi.stubGlobal('fetch', async (url, opts) => {
      calls.push({ url, method: opts.method });
      return { ok: true, json: async () => (opts.method === 'POST'
        ? { droppedThrough: 3, droppedHash: 'cd'.repeat(32), ts: 't', psrSig: 's', keyId: 'k1', anchoredAt: 'a' }
        : []) };
    });
    const signed = await psrClient.attestCheckpoint({ droppedThrough: 3, droppedHash: 'cd'.repeat(32), ts: 't' });
    expect(signed.droppedThrough).toBe(3);
    await psrClient.getCheckpointAttestations();
    expect(calls[0].url).toBe('http://psr.test/audit/checkpoint');
    expect(calls[1].url).toBe('http://psr.test/audit/checkpoints');
    vi.unstubAllGlobals();
  });
});

// Installs a checkpoint into the raw store WITHOUT going through
// _checkpointAuditChain() (which db._checkpointForTests() always calls, and
// which — per Task 5's design — unconditionally nudges notifyCheckpoint() on
// every checkpoint it creates). This simulates a checkpoint this process never
// witnessed being created: forged directly into the store by a DB_KEY holder,
// or written by a prior process instance before a crash. Mirrors the pattern
// used in auditVerify.test.js's forged-checkpoint scenarios.
function installUnwitnessedCheckpoint(droppedEntry, keptEntries) {
  const checkpoint = {
    seq: droppedEntry.seq, ts: 't', type: 'checkpoint', actor: 'system',
    payload: { droppedThrough: droppedEntry.seq, droppedHash: droppedEntry.hash, droppedCount: 1 },
    prevHash: 'GENESIS',
  };
  checkpoint.hash = db._hashAuditEntryForTests(checkpoint);
  db._setAuditChainForTests([checkpoint, ...keptEntries]);
  return checkpoint;
}

describe('witnessed-checkpoint worker rules', () => {
  it('attests a creation-notified checkpoint BEFORE anchoring newer heads', async () => {
    db.appendAuditEvent('t', 'a', {}); db.appendAuditEvent('t', 'a', {});
    db._checkpointForTests();
    const cp = db.getCheckpointEntry();
    anchor.notifyCheckpoint();                                  // creation-time knowledge
    const order = [];
    vi.spyOn(psrClient, 'attestCheckpoint').mockImplementation(async (b) => {
      order.push('attest');
      return signCp(priv, 'k1', { ...b });
    });
    vi.spyOn(psrClient, 'anchorAuditHead').mockImplementation(async (b) => {
      order.push('head');
      return { ...b, psrSig: 's', keyId: 'k1', anchoredAt: 'a' };
    });
    await anchor._tickForTests();
    expect(order[0]).toBe('attest');
    expect(db.getCheckpointAttestations()).toHaveLength(1);
    expect(anchor.getPendingCheckpoint()).toBeNull();           // cleared on success
  });

  it('halts head-anchoring while a pending attest keeps failing', async () => {
    db.appendAuditEvent('t', 'a', {}); db.appendAuditEvent('t', 'a', {});
    db._checkpointForTests();
    anchor.notifyCheckpoint();
    vi.spyOn(psrClient, 'attestCheckpoint').mockRejectedValue(new Error('psr down'));
    const headSpy = vi.spyOn(psrClient, 'anchorAuditHead');
    const r = await anchor._tickForTests();
    expect(headSpy).not.toHaveBeenCalled();
    expect(r.anchored).toBe(false);
    expect(anchor.getPendingCheckpoint()).not.toBeNull();       // retained for retry
  });

  it('NEVER auto-attests a store-found checkpoint (quarantine) — the self-review flaw', async () => {
    const e1 = db.appendAuditEvent('t', 'a', {});
    const e2 = db.appendAuditEvent('t', 'a', {});
    installUnwitnessedCheckpoint(e1, [e2]);                      // checkpoint exists in store...
    // ...but no notifyCheckpoint() — e.g. forged offline, or crash before attest.
    const attSpy = vi.spyOn(psrClient, 'attestCheckpoint');
    const headSpy = vi.spyOn(psrClient, 'anchorAuditHead');
    const r = await anchor._tickForTests();
    expect(attSpy).not.toHaveBeenCalled();
    expect(headSpy).not.toHaveBeenCalled();
    expect(r.skipped).toBe('checkpoint-quarantine');
  });

  it('resumes normally once the store checkpoint has a sig-valid cached attestation', async () => {
    db.appendAuditEvent('t', 'a', {}); const e2 = db.appendAuditEvent('t', 'a', {});
    db._checkpointForTests();
    const cp = db.getCheckpointEntry();
    db.recordCheckpointAttestation(signCp(priv, 'k1', { ...cp, ts: 't' }));
    const headSpy = vi.spyOn(psrClient, 'anchorAuditHead')
      .mockImplementation(async (b) => ({ ...b, psrSig: 's', keyId: 'k1', anchoredAt: 'a' }));
    await anchor._tickForTests();
    expect(headSpy).toHaveBeenCalled();
  });

  it('a FORGED cached attestation does not unblock the worker', async () => {
    const e1 = db.appendAuditEvent('t', 'a', {});
    const e2 = db.appendAuditEvent('t', 'a', {});
    installUnwitnessedCheckpoint(e1, [e2]);
    const cp = db.getCheckpointEntry();
    db.recordCheckpointAttestation({ ...cp, ts: 't', psrSig: Buffer.from('nope').toString('base64'), keyId: 'k1', anchoredAt: 'a' });
    const r = await anchor._tickForTests();
    expect(r.skipped).toBe('checkpoint-quarantine');
  });

  it('attestCurrentCheckpoint (operator path) attests deliberately and unblocks', async () => {
    db.appendAuditEvent('t', 'a', {}); db.appendAuditEvent('t', 'a', {});
    db._checkpointForTests();
    vi.spyOn(psrClient, 'attestCheckpoint').mockImplementation(async (b) => signCp(priv, 'k1', { ...b }));
    const cp = await anchor.attestCurrentCheckpoint();
    expect(cp.droppedThrough).toBe(db.getCheckpointEntry().droppedThrough);
    expect(db.getCheckpointAttestations()).toHaveLength(1);
  });
});
