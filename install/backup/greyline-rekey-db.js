#!/usr/bin/env node
'use strict';
// Re-key a greyline.json blob from DB_KEY_OLD to DB_KEY_NEW.
//
// Decrypts the file with the OLD key, re-encrypts it with the NEW key, and
// round-trip verifies (decrypt-with-new === original plaintext, and it parses
// as JSON) BEFORE writing anything. Fail-LOUD: on ANY problem it exits non-zero
// and leaves the live file byte-for-byte untouched.
//
// Re-implements the GCM format on purpose. server/db.js is deliberately lenient
// (on a bad key it logs and starts with an EMPTY store, then overwrites the file
// with an empty DB on the next save), so it can NOT be trusted to verify a
// re-key. This script is the careful counterpart that the DB_KEY-rotation
// procedure depends on. Format, identical to db.js + greyline-verify-blob.js:
//   base64( iv[12] | tag[16] | ciphertext ),  AES-256-GCM,  key = sha256(DB_KEY).
//
// Usage:
//   DB_KEY_OLD=… DB_KEY_NEW=… node greyline-rekey-db.js <file> [--apply] [--out PATH] [--force]
//
//   (no --apply)  DRY RUN. Writes the re-keyed blob to <file>.rekeyed (or --out),
//                 verifies that output decrypts with the NEW key, and leaves the
//                 live <file> completely untouched. Safe to run anytime, even
//                 while the monitor is live. This is the default.
//   --apply       Refuses if the monitor still appears to be listening (see
//                 MONITOR_PORT), then snapshots <file> -> <file>.pre-rekey.<ts>,
//                 atomically replaces <file> (tmp + fsync + rename, preserving
//                 the ORIGINAL file's mode/owner so the deploy-user monitor can
//                 still read it), re-verifies on disk, waits a settle interval
//                 and re-verifies again (catches a still-running monitor that
//                 clobbers post-apply), and neutralizes the now-stale OLD-key
//                 greyline.json.bak that db.js maintains.
//   --force       Skip the monitor liveness check (use only if you are certain
//                 the monitor is stopped and the port probe is unreliable).
//   --out PATH    Dry-run output path (default <file>.rekeyed). Invalid with --apply.
//
// Env: DB_KEY_OLD, DB_KEY_NEW (required; rejected if they carry surrounding
//      whitespace — the monitor's dotenv strips it, which would silently produce
//      a key mismatch and data loss). MONITOR_PORT (default 3001) for the apply
//      liveness probe. REKEY_SETTLE_MS (default 2500) post-apply settle recheck.
//
// Never prints key material — only a non-secret fingerprint of the derived NEW
// key so the operator can confirm the value they place in .env matches. Exit
// codes: 0 ok, 1 operational failure (nothing destructive happened), 2 usage.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const net = require('net');

function die(code, msg) { console.error(`[rekey] ${msg}`); process.exit(code); }
function deriveKey(raw) { return crypto.createHash('sha256').update(raw).digest(); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Decrypt a base64(iv|tag|ct) blob to a Buffer. Throws on a bad key / corrupt
// input (GCM auth-tag mismatch) — a wrong OLD key must fail loud, never silently
// produce garbage.
function decryptToBuf(blobB64, key) {
  const buf = Buffer.from(blobB64, 'base64');
  if (buf.length < 28) throw new Error('blob too short to contain iv+tag');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

// Encrypt a Buffer to base64(iv|tag|ct) with a fresh random IV — byte-identical
// to what server/db.js `encrypt()` produces.
function encryptFromBuf(plainBuf, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plainBuf), c.final()]);
  const tag = c.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString('base64');
}

// Make a just-renamed/created file crash-durable by fsyncing its directory.
// No-op on platforms/filesystems that disallow opening a dir as a fd (Windows
// EISDIR/EPERM, some network FS) — durability there is a separate concern and
// must not break the run.
function fsyncDir(dirPath) {
  let dfd;
  try { dfd = fs.openSync(dirPath, 'r'); } catch { return; }
  try { fs.fsyncSync(dfd); } catch { /* unsupported here */ }
  finally { fs.closeSync(dfd); }
}

// Probe whether anything is accepting TCP connections on host:port.
function probeListening(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (v) => { if (done) return; done = true; try { sock.destroy(); } catch { /* */ } resolve(v); };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false)); // ECONNREFUSED => nothing listening
    try { sock.connect(port, host); } catch { finish(false); }
  });
}

// Whether the current (POSIX) process can reproduce `refStat`'s owner on a new
// file: true if not POSIX, if root, or if we already are that owner.
function canPreserveOwner(refStat) {
  if (!process.getuid) return true;            // Windows: no ownership concept
  const uid = process.getuid();
  return uid === 0 || uid === refStat.uid;
}

// Atomic write preserving the reference file's mode + owner. In strict mode
// (the destructive apply path) it refuses to commit a file whose owner it cannot
// reproduce — a root-owned greyline.json would make the deploy-user monitor
// unable to read it (start-fresh -> data loss).
function atomicWritePreserving(targetPath, contentStr, refStatPath, strict) {
  let refStat = null;
  try { refStat = fs.statSync(refStatPath); } catch { /* no reference -> defaults */ }
  if (strict && refStat && !canPreserveOwner(refStat)) {
    die(1, `cannot preserve owner uid=${refStat.uid} gid=${refStat.gid} of ${refStatPath} ` +
      `(running as uid=${process.getuid()}). Run as that owner (the monitor's user, usually "deploy") or as root. Nothing written.`);
  }
  const tmp = `${targetPath}.rekey.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w', refStat ? (refStat.mode & 0o777) : 0o600);
    try { fs.writeFileSync(fd, contentStr); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (refStat) {
      try { fs.chmodSync(tmp, refStat.mode & 0o777); } catch { /* best effort */ }
      try { fs.chownSync(tmp, refStat.uid, refStat.gid); }
      catch (e) {
        // In strict mode the post-apply owner-mismatch check (below, in the apply
        // path) is the backstop if this rare chown failure (e.g. NFS root-squash)
        // slips through; in dry-run a wrong-owned side artifact is harmless.
        if (process.getuid && refStat.uid !== process.getuid()) {
          console.warn(`[rekey] WARN: could not preserve owner uid=${refStat.uid} gid=${refStat.gid} (${e.code}) on ${targetPath}.`);
        }
      }
    }
    fs.renameSync(tmp, targetPath);
    fsyncDir(path.dirname(path.resolve(targetPath))); // make the rename itself durable
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* nothing to clean up */ }
    throw e;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  let file = null, apply = false, out = null, force = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') apply = true;
    else if (a === '--force') force = true;
    else if (a === '--out') out = argv[++i] ?? die(2, 'usage: --out requires a path argument');
    else if (a.startsWith('--')) die(2, `unknown flag: ${a}`);
    else if (file === null) file = a;
    else die(2, `unexpected extra argument: ${a}`);
  }

  const oldRaw = process.env.DB_KEY_OLD;
  const newRaw = process.env.DB_KEY_NEW;
  if (!file || !oldRaw || !newRaw) {
    die(2, 'usage: DB_KEY_OLD=… DB_KEY_NEW=… node greyline-rekey-db.js <file> [--apply] [--out PATH] [--force]');
  }
  // dotenv strips surrounding whitespace from unquoted .env values, so a key with
  // a stray space/CRLF would re-encrypt the file with a key the monitor can never
  // reproduce -> silent data loss. Reject loudly rather than silently trim.
  for (const [n, v] of [['DB_KEY_OLD', oldRaw], ['DB_KEY_NEW', newRaw]]) {
    if (v !== v.trim()) {
      die(2, `${n} has leading/trailing whitespace. The monitor's dotenv strips it from .env, ` +
        `which would guarantee a key mismatch and TOTAL DATA LOSS. Set it with no surrounding whitespace.`);
    }
  }
  if (oldRaw === newRaw) die(2, 'DB_KEY_OLD and DB_KEY_NEW are identical — nothing to rotate.');
  if (apply && out) die(2, '--out is only valid for a dry run; --apply writes in place.');
  if (!fs.existsSync(file)) die(1, `file not found: ${file}`);

  const oldKey = deriveKey(oldRaw);
  const newKey = deriveKey(newRaw);

  // --- read + decrypt with OLD key (fail loud on wrong key / corruption) ---
  const raw = fs.readFileSync(file, 'utf8').trim();
  if (raw.length === 0) die(1, 'file is empty — refusing to re-key (nothing to recover).');

  let plainBuf, sourceWasPlaintext = false;
  if (raw.startsWith('{')) {
    sourceWasPlaintext = true;
    plainBuf = Buffer.from(raw, 'utf8');
    console.warn('[rekey] WARN: source file is UNENCRYPTED plaintext JSON — encrypting it with DB_KEY_NEW.');
  } else {
    try { plainBuf = decryptToBuf(raw, oldKey); }
    catch (e) { die(1, `decrypt with DB_KEY_OLD FAILED (${e.message}). Wrong old key or corrupt file — nothing written.`); }
  }

  // --- sanity: it must be the real store (valid JSON, expected shape) ---
  let parsed;
  try { parsed = JSON.parse(plainBuf.toString('utf8')); }
  catch (e) { die(1, `decrypted content is not valid JSON (${e.message}) — refusing to re-key.`); }
  if (typeof parsed !== 'object' || parsed === null || typeof parsed.clients !== 'object' || Array.isArray(parsed.clients)) {
    die(1, 'decrypted JSON does not look like a greyline store (missing/!object `clients`) — refusing to re-key.');
  }
  const stats = {
    clients: Object.keys(parsed.clients).length,
    companies: parsed.companies ? Object.keys(parsed.companies).length : 0,
    users: Array.isArray(parsed.users) ? parsed.users.length : 0,
    audit: Array.isArray(parsed.auditChain) ? parsed.auditChain.length : 0,
  };

  // --- re-encrypt with NEW key, then ROUND-TRIP VERIFY in memory ---
  const newBlob = encryptFromBuf(plainBuf, newKey);
  let rtBuf;
  try { rtBuf = decryptToBuf(newBlob, newKey); }
  catch (e) { die(1, `round-trip decrypt with DB_KEY_NEW FAILED (${e.message}) — BUG, nothing written.`); }
  if (!rtBuf.equals(plainBuf)) die(1, 'round-trip mismatch: new-key decrypt != original plaintext — nothing written.');
  try { JSON.parse(rtBuf.toString('utf8')); }
  catch (e) { die(1, `round-trip content not valid JSON (${e.message}) — nothing written.`); }
  if (!sourceWasPlaintext) {
    let oldStillWorks = false;
    try { decryptToBuf(newBlob, oldKey); oldStillWorks = true; } catch { /* expected */ }
    if (oldStillWorks) die(1, 'sanity FAILED: re-keyed blob still decrypts with the OLD key — nothing written.');
  }

  // Non-secret fingerprint of the derived NEW key. Lets the operator confirm the
  // value they paste into .env reproduces the same key BEFORE starting the monitor
  // (verify-blob.js is the authoritative gate; see the rotation runbook).
  const fp = crypto.createHash('sha256').update(newKey).digest('hex').slice(0, 8);
  console.log(`[rekey] decrypted OK with OLD key — store: clients=${stats.clients} companies=${stats.companies} users=${stats.users} auditChain=${stats.audit}`);
  console.log('[rekey] re-encrypted with NEW key — round-trip verified (decrypts with NEW, fails with OLD).');
  console.log(`[rekey] NEW key fingerprint=${fp} (DB_KEY_NEW length=${newRaw.length}). Confirm the DB_KEY you put in .env reproduces it (see rotation runbook).`);

  // --- write: DRY RUN ---
  if (!apply) {
    const outPath = out || `${file}.rekeyed`;
    atomicWritePreserving(outPath, newBlob, file, false);
    const onDisk = fs.readFileSync(outPath, 'utf8').trim();
    if (!decryptToBuf(onDisk, newKey).equals(plainBuf)) die(1, `on-disk verify of ${outPath} FAILED — do not use it.`);
    console.log(`[rekey] DRY RUN complete. Re-keyed blob written + verified: ${outPath}`);
    console.log(`[rekey] Live file UNTOUCHED: ${file}`);
    console.log('[rekey] Next: stop the monitor, re-run with --apply, then run the verify-blob gate before starting it. See the rotation runbook.');
    return;
  }

  // --- write: --apply (destructive, with safety rails) ---
  let origStat = null;
  try { origStat = fs.statSync(file); } catch { /* */ }
  // Feasibility: refuse early (before any backup) if we can't reproduce the owner.
  if (origStat && !canPreserveOwner(origStat)) {
    die(1, `--apply must run as the file owner (uid=${origStat.uid}) or root; running as uid=${process.getuid()}. Nothing written.`);
  }
  // Liveness interlock: a still-running monitor will clobber the re-key with an
  // OLD-key save AFTER we exit. Refuse if the monitor port answers.
  const port = Number(process.env.MONITOR_PORT || 3001);
  if (!force) {
    const live = await probeListening('127.0.0.1', port, 1000);
    if (live) {
      die(1, `something is listening on 127.0.0.1:${port} — the monitor may still be running. ` +
        `Run \`systemctl stop greyline-monitor\` (ensure it can't auto-restart), confirm nothing is on :${port}, then retry. ` +
        `Use --force ONLY if you are certain it is stopped and the probe is unreliable.`);
    }
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${file}.pre-rekey.${ts}`;
  fs.copyFileSync(file, backup);
  if (origStat) {
    try { fs.chmodSync(backup, origStat.mode & 0o777); } catch { /* best effort */ }
    try { fs.chownSync(backup, origStat.uid, origStat.gid); } catch { /* keep recovery artifact owned like original */ }
  }
  try { const bfd = fs.openSync(backup, 'r+'); try { fs.fsyncSync(bfd); } finally { fs.closeSync(bfd); } } catch { /* */ }
  fsyncDir(path.dirname(path.resolve(backup)));
  console.log(`[rekey] backed up live file -> ${backup}`);

  // Reference the ORIGINAL file for owner/mode (still untouched here), NOT the backup.
  atomicWritePreserving(file, newBlob, file, true);

  // Owner must match the original — a wrong owner = monitor can't read = data loss.
  if (origStat && process.getuid) {
    const fin = fs.statSync(file);
    if (fin.uid !== origStat.uid || fin.gid !== origStat.gid) {
      die(1, `OWNER MISMATCH after apply: ${file} is uid=${fin.uid} gid=${fin.gid}, expected uid=${origStat.uid} gid=${origStat.gid}. ` +
        `RESTORE: cp ${backup} ${file} && chown ${origStat.uid}:${origStat.gid} ${file} && chmod ${(origStat.mode & 0o777).toString(8)} ${file}; do NOT start the monitor.`);
    }
  }

  let onDisk = fs.readFileSync(file, 'utf8').trim();
  if (!decryptToBuf(onDisk, newKey).equals(plainBuf)) {
    die(1, `on-disk verify of ${file} FAILED after apply — RESTORE FROM ${backup} (OLD-key) and do NOT start the monitor with the new key.`);
  }

  // Settle recheck: if the monitor was still running, its next save reverts the
  // file to OLD-key shortly after our rename. Wait and re-verify to catch it.
  // Default 2500ms; an explicit 0 disables it on purpose, but a malformed value
  // (empty / NaN / negative) must NOT silently drop this net — warn + default.
  let settle = 2500;
  const settleRaw = process.env.REKEY_SETTLE_MS;
  if (settleRaw !== undefined) {
    const n = Number(settleRaw);
    if (settleRaw.trim() !== '' && Number.isFinite(n) && n >= 0) settle = n;
    else console.warn(`[rekey] WARN: ignoring invalid REKEY_SETTLE_MS=${JSON.stringify(settleRaw)} — using ${settle}ms.`);
  }
  if (settle > 0) {
    await sleep(settle);
    onDisk = fs.readFileSync(file, 'utf8').trim();
    let stillNew = false;
    try { stillNew = decryptToBuf(onDisk, newKey).equals(plainBuf); } catch { /* */ }
    if (!stillNew) {
      die(1, `${file} changed after apply and no longer decrypts with the NEW key — the monitor is almost certainly STILL RUNNING ` +
        `and clobbered it. Stop greyline-monitor, RESTORE FROM ${backup} (OLD-key), and retry.`);
    }
  }

  // Neutralize the stale OLD-key greyline.json.bak that db.js maintains, so a
  // reflexive `cp greyline.json.bak greyline.json` recovery can't reintroduce an
  // OLD-key file under a NEW-key .env. db.js regenerates a fresh NEW-key .bak on
  // the monitor's first successful save.
  const bak = `${file}.bak`;
  if (fs.existsSync(bak)) {
    const archived = `${bak}.old-key.${ts}`;
    try { fs.renameSync(bak, archived); console.log(`[rekey] moved stale OLD-key ${bak} -> ${archived}`); } catch { /* */ }
  }

  console.log(`[rekey] APPLIED + verified on disk: ${file} now decrypts with DB_KEY_NEW (owner/mode preserved).`);
  console.log('[rekey] BEFORE starting the monitor: run the verify-blob gate as the monitor user against the EXACT .env value (see rotation runbook). Only start if it prints "[verify-blob] OK".');
  console.log(`[rekey] Local OLD-key backup of the pre-rotation FILE kept at ${backup} — delete THIS FILE once the monitor is healthy on the new key.`);
  console.log('[rekey] DO NOT discard the OLD DB_KEY: off-site restic/R2 snapshots from before this rotation are still OLD-key-encrypted and persist ~6 months (keep-monthly 6).');
  console.log(`[rekey] Keep the OLD DB_KEY escrowed, labelled "RETIRED — decrypts greyline snapshots before ${ts}"; retire it only after the last pre-rotation snapshot ages out.`);
}

main().catch((e) => die(1, `unexpected error: ${e && e.message ? e.message : e}`));
