import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let db, dbFile, dbKey;

// Corrupt entries EXACTLY like prod: append normally (payload includes an
// `extra` key), then delete that key from the persisted payload while leaving
// the entry's stored hash untouched. The stored hash was computed over the
// full payload (extra included); after deletion, _hashEntry(entry) no longer
// matches entry.hash — a false "chain broken" even though every OTHER field
// (seq/ts/type/actor/prevHash) plus the surviving payload content is intact.
function corruptEntries(chain, indices) {
  for (const i of indices) delete chain[i].payload.extra;
  db._setAuditChainForTests(chain);
}

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-repair-audit-')), 'greyline.json');
  dbKey = 'test-key-repair-audit';
  process.env.DB_FILE = dbFile;
  process.env.DB_KEY = dbKey;
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  db._resetForTests();
});

describe('db.repairAuditChain', () => {
  it('1. fixture sanity: verifyAuditChain reports broken at the corrupted seq', () => {
    db.appendAuditEvent('t', 'a', { k: 1, extra: 'x' });
    const e2 = db.appendAuditEvent('t', 'a', { k: 2, extra: 'x' });
    db.appendAuditEvent('t', 'a', { k: 3, extra: 'x' });
    corruptEntries(db.getAuditChain(), [1]);
    const v = db.verifyAuditChain();
    expect(v.ok).toBe(false);
    expect(v.brokenAtSeq).toBe(e2.seq);
  });

  it('2. dry-run reports correct brokenSeqs and mutates nothing', () => {
    db.appendAuditEvent('t', 'a', { k: 1, extra: 'x' });
    const e2 = db.appendAuditEvent('t', 'a', { k: 2, extra: 'x' });
    db.appendAuditEvent('t', 'a', { k: 3, extra: 'x' });
    corruptEntries(db.getAuditChain(), [1]);

    const fileBefore = fs.readFileSync(dbFile, 'utf8');
    const result = db.repairAuditChain({ apply: false });
    expect(result).toEqual({
      ok: true,
      brokenCount: 1,
      brokenSeqs: [e2.seq],
      firstBrokenSeq: e2.seq,
      wouldRepair: true,
      applied: false,
    });

    // no mutation: chain state + on-disk file both unchanged
    expect(db.verifyAuditChain().ok).toBe(false);
    const fileAfter = fs.readFileSync(dbFile, 'utf8');
    expect(fileAfter).toBe(fileBefore);

    // default apply=false when omitted entirely
    const result2 = db.repairAuditChain();
    expect(result2.applied).toBe(false);
  });

  it('2b. dry-run on an already-healthy chain reports nothing to repair', () => {
    db.appendAuditEvent('t', 'a', { k: 1 });
    db.appendAuditEvent('t', 'a', { k: 2 });
    const result = db.repairAuditChain({ apply: false });
    expect(result).toEqual({
      ok: true,
      brokenCount: 0,
      brokenSeqs: [],
      firstBrokenSeq: null,
      wouldRepair: false,
      applied: false,
    });
  });

  it('3. apply repairs: verify ok, payload content preserved, head hash changed', () => {
    db.appendAuditEvent('t', 'a', { k: 1, extra: 'x' });
    const e2 = db.appendAuditEvent('t', 'a', { k: 2, extra: 'x' });
    db.appendAuditEvent('t', 'a', { k: 3, extra: 'x' });
    corruptEntries(db.getAuditChain(), [1]);

    const preChain = db.getAuditChain();
    const prePayloads = preChain.map((e) => JSON.parse(JSON.stringify(e.payload)));
    const preIdentity = preChain.map((e) => ({ seq: e.seq, ts: e.ts, type: e.type, actor: e.actor }));
    const preHeadHash = preChain[preChain.length - 1].hash;

    const result = db.repairAuditChain({ apply: true });
    expect(result.ok).toBe(true);
    expect(result.applied).toBe(true);
    expect(result.brokenSeqs).toEqual([e2.seq]);
    expect(result.repairedThroughSeq).toBe(preChain[preChain.length - 1].seq);

    expect(db.verifyAuditChain()).toEqual({ ok: true, brokenAtSeq: null });

    const postChain = db.getAuditChain();
    expect(postChain).toHaveLength(preChain.length);
    postChain.forEach((e, i) => {
      // Content preservation is total: payload AND every identity field
      // (seq/ts/type/actor) are untouched — repair changes ONLY prevHash/hash.
      expect(e.payload).toEqual(prePayloads[i]);
      expect({ seq: e.seq, ts: e.ts, type: e.type, actor: e.actor }).toEqual(preIdentity[i]);
    });
    const postHeadHash = postChain[postChain.length - 1].hash;
    expect(postHeadHash).not.toBe(preHeadHash);

    // entries strictly before the first broken one are untouched byte-for-byte
    expect(postChain[0]).toEqual(preChain[0]);
  });

  it('4. cascades through multiple non-adjacent broken entries to a valid head', () => {
    const events = [];
    for (let i = 0; i < 6; i++) events.push(db.appendAuditEvent('t', 'a', { k: i, extra: 'x' }));
    corruptEntries(db.getAuditChain(), [1, 3, 5]);

    expect(db.verifyAuditChain().ok).toBe(false);
    const result = db.repairAuditChain({ apply: true });
    expect(result.ok).toBe(true);
    expect(result.applied).toBe(true);
    expect([...result.brokenSeqs].sort((a, b) => a - b)).toEqual(
      [events[1].seq, events[3].seq, events[5].seq]
    );
    expect(db.verifyAuditChain()).toEqual({ ok: true, brokenAtSeq: null });
  });

  it('5. refuses when a checkpoint sits at/after the first broken entry, mutating nothing', () => {
    const e1 = db.appendAuditEvent('t', 'a', { k: 1, extra: 'x' });
    const e2 = db.appendAuditEvent('t', 'a', { k: 2, extra: 'x' });
    const chain = db.getAuditChain();
    delete chain[0].payload.extra; // corrupt e1 (index 0) without saving yet

    // A checkpoint placed AFTER the broken entry (index 1).
    const cp = {
      seq: e2.seq,
      ts: 'x',
      type: 'checkpoint',
      actor: 'system',
      payload: { droppedThrough: e2.seq, droppedHash: e2.hash, droppedCount: e2.seq },
      prevHash: db._genesisForTests(),
    };
    cp.hash = db._hashAuditEntryForTests(cp);
    db._setAuditChainForTests([chain[0], cp]);

    const fileBefore = fs.readFileSync(dbFile, 'utf8');
    const dryResult = db.repairAuditChain({ apply: false });
    expect(dryResult).toEqual({ ok: false, reason: 'checkpoint in repair region' });
    const applyResult = db.repairAuditChain({ apply: true });
    expect(applyResult).toEqual({ ok: false, reason: 'checkpoint in repair region' });

    const fileAfter = fs.readFileSync(dbFile, 'utf8');
    expect(fileAfter).toBe(fileBefore);
  });

  it('apply drops local anchors at/after the first broken seq and keeps earlier ones (dry-run drops none)', () => {
    const e1 = db.appendAuditEvent('t', 'a', { k: 1, extra: 'x' });
    const e2 = db.appendAuditEvent('t', 'a', { k: 2, extra: 'x' });
    const e3 = db.appendAuditEvent('t', 'a', { k: 3, extra: 'x' });
    // Local anchor cache: one BELOW the repair boundary (commits to an
    // untouched hash — must survive) and one AT/AFTER it (commits to a
    // pre-repair hash — must be dropped).
    db.recordAuditAnchor({ seq: e1.seq, headHash: e1.hash, ts: 't1', psrSig: 's1', keyId: 'k1', anchoredAt: 1 });
    db.recordAuditAnchor({ seq: e3.seq, headHash: e3.hash, ts: 't3', psrSig: 's3', keyId: 'k1', anchoredAt: 1 });
    corruptEntries(db.getAuditChain(), [1]); // firstBrokenSeq = e2.seq

    // Dry-run never touches the anchor cache.
    const dry = db.repairAuditChain({ apply: false });
    expect(dry.wouldRepair).toBe(true);
    expect(db.getAuditAnchors().map((a) => a.seq)).toEqual([e1.seq, e3.seq]);

    const result = db.repairAuditChain({ apply: true });
    expect(result.ok).toBe(true);
    expect(result.droppedLocalAnchors).toBe(1);
    expect(result.droppedCheckpointAttestations).toBe(0);
    expect(db.getAuditAnchors().map((a) => a.seq)).toEqual([e1.seq]);
  });

  it('degraded-path anchored verify after repair does not false-alarm from a stale local anchor', async () => {
    // Reproduces prod's failure mode: PSR anchored the PRE-repair head into
    // the monitor's LOCAL cache; after repair every hash from the first
    // broken seq changed. If the stale anchor survived, a PSR-unreachable
    // verify (which falls back to the local cache) would report a permanent
    // false "rewritten prefix" tamper. The repair must have removed it.
    const kp = crypto.generateKeyPairSync('ed25519');
    process.env.PSR_AUDIT_KEYS = JSON.stringify([{ keyId: 'k1', pub: kp.publicKey.export({ format: 'jwk' }).x }]);
    try {
      for (const m of ['../psrClient.js', '../provenance.js', '../auditVerify.js', '../email.js', '../auditAnchor.js']) {
        try { delete require.cache[require.resolve(m)]; } catch { /* optional dep */ }
      }
      const psrClient = require('../psrClient.js');
      const provenance = require('../provenance.js');
      const verify = require('../auditVerify.js');

      db.appendAuditEvent('t', 'a', { k: 1, extra: 'x' });
      db.appendAuditEvent('t', 'a', { k: 2, extra: 'x' });
      const e3 = db.appendAuditEvent('t', 'a', { k: 3, extra: 'x' });
      // Validly-signed anchor over the PRE-repair head (like prod's seq-74).
      const canon = provenance.canonicalize({ seq: e3.seq, headHash: e3.hash, ts: 't3' });
      const psrSig = crypto.sign(null, Buffer.from(canon, 'utf8'), kp.privateKey).toString('base64');
      db.recordAuditAnchor({ seq: e3.seq, headHash: e3.hash, ts: 't3', psrSig, keyId: 'k1', anchoredAt: 1 });

      corruptEntries(db.getAuditChain(), [1]);

      // Sanity of the failure mode itself: BEFORE repair, the degraded verify
      // with this cached anchor is already not-ok (broken chain), and the
      // anchor's headHash no longer matches anything post-repair.
      const result = db.repairAuditChain({ apply: true });
      expect(result.droppedLocalAnchors).toBe(1);
      db.save(); // persist like the CLI does (via its appendAuditEvent)

      vi.spyOn(psrClient, 'getAuditAnchors').mockRejectedValue(new Error('psr down'));
      const r = await verify.verifyAuditChainAnchored({ fireAlarm: false });
      expect(r.ok).toBe(true);
      expect(r.source).toBe('local');
    } finally {
      delete process.env.PSR_AUDIT_KEYS;
      vi.restoreAllMocks();
    }
  });
});

describe('6. CLI: server/scripts/repair-audit-chain.js', () => {
  const cliPath = path.join(__dirname, '..', 'scripts', 'repair-audit-chain.js');
  let dummyServer;

  afterEach(async () => {
    if (dummyServer) {
      await new Promise((resolve) => dummyServer.close(resolve));
      dummyServer = null;
    }
  });

  function childEnv(overrides = {}) {
    const env = { ...process.env, DB_FILE: dbFile, DB_KEY: dbKey, ...overrides };
    delete env.NODE_ENV; // CLI must run as if NODE_ENV is unset (production)
    return env;
  }

  it('dry-run prints brokenSeqs and does not modify the file; --apply repairs + backs up + records chain_repaired', () => {
    db.appendAuditEvent('t', 'a', { k: 1, extra: 'x' });
    const e2 = db.appendAuditEvent('t', 'a', { k: 2, extra: 'x' });
    corruptEntries(db.getAuditChain(), [1]);

    const fileBeforeDry = fs.readFileSync(dbFile, 'utf8');
    const dryOut = execFileSync('node', [cliPath], { env: childEnv(), encoding: 'utf8' });
    expect(dryOut).toMatch(String(e2.seq));
    expect(dryOut).toMatch(/DRY RUN/);
    const fileAfterDry = fs.readFileSync(dbFile, 'utf8');
    expect(fileAfterDry).toBe(fileBeforeDry);

    const applyOut = execFileSync('node', [cliPath, '--apply', '--force'], {
      env: childEnv(),
      encoding: 'utf8',
    });
    expect(applyOut).toMatch(/APPLIED/);

    // Backup file was created next to DB_FILE.
    const dir = path.dirname(dbFile);
    const base = path.basename(dbFile);
    const backups = fs.readdirSync(dir).filter((f) => f.startsWith(`${base}.pre-repair-`));
    expect(backups.length).toBe(1);

    // Fresh reload (fresh process would also see this) verifies ok and the
    // chain_repaired event is the new head.
    delete require.cache[require.resolve('../db.js')];
    const db2 = require('../db.js');
    expect(db2.verifyAuditChain()).toEqual({ ok: true, brokenAtSeq: null });
    const chain2 = db2.getAuditChain();
    const head = chain2[chain2.length - 1];
    expect(head.type).toBe('chain_repaired');
    expect(head.actor).toBe('operator-tool');
    expect(head.payload.brokenSeqs).toEqual([e2.seq]);
  });

  it('--apply exits 2 and restores the original file when the final persist fails silently', () => {
    db.appendAuditEvent('t', 'a', { k: 1, extra: 'x' });
    db.appendAuditEvent('t', 'a', { k: 2, extra: 'x' });
    corruptEntries(db.getAuditChain(), [1]);
    const fileBefore = fs.readFileSync(dbFile, 'utf8');

    // db.js save() writes `${DB_FILE}.tmp` then renames over DB_FILE, and
    // SWALLOWS its own errors (logs only, never throws). Planting a DIRECTORY
    // at the tmp path makes fs.openSync(tmp, 'w') throw deterministically on
    // every platform, so the CLI's final persist (appendAuditEvent's save)
    // silently fails and DB_FILE is left unrepaired — exactly the class of
    // failure the CLI's independent on-disk re-verify must catch.
    fs.mkdirSync(`${dbFile}.tmp`);

    let err;
    try {
      execFileSync('node', [cliPath, '--apply', '--force'], { env: childEnv(), encoding: 'utf8' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeTruthy();
    expect(err.status).toBe(2);
    // Loud failure mentioning the on-disk state, and the original file intact.
    expect(String(err.stderr)).toMatch(/ON-DISK|persist/i);
    expect(fs.readFileSync(dbFile, 'utf8')).toBe(fileBefore);
  });

  it('refuses when DB_FILE/DB_KEY are unset', () => {
    const env = { ...process.env };
    delete env.DB_FILE;
    delete env.DB_KEY;
    delete env.NODE_ENV;
    expect(() => execFileSync('node', [cliPath], { env, encoding: 'utf8' })).toThrow();
  });

  it('--apply refuses (and leaves the file untouched) while something is listening on MONITOR_PORT', async () => {
    db.appendAuditEvent('t', 'a', { k: 1, extra: 'x' });
    db.appendAuditEvent('t', 'a', { k: 2, extra: 'x' });
    corruptEntries(db.getAuditChain(), [1]);

    dummyServer = net.createServer();
    await new Promise((resolve) => dummyServer.listen(0, '127.0.0.1', resolve));
    const port = dummyServer.address().port;

    const fileBefore = fs.readFileSync(dbFile, 'utf8');
    expect(() =>
      execFileSync('node', [cliPath, '--apply'], {
        env: childEnv({ MONITOR_PORT: String(port) }),
        encoding: 'utf8',
      })
    ).toThrow();

    const fileAfter = fs.readFileSync(dbFile, 'utf8');
    expect(fileAfter).toBe(fileBefore);
    const dir = path.dirname(dbFile);
    const base = path.basename(dbFile);
    const backups = fs.readdirSync(dir).filter((f) => f.startsWith(`${base}.pre-repair-`));
    expect(backups.length).toBe(0); // liveness check happens before backup is taken
  });
});
