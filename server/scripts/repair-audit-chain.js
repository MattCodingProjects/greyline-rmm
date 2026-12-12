#!/usr/bin/env node
'use strict';
// Repair the audit-chain entries corrupted by the undefined-key payload
// serialization bug (fixed in commit 4ed304a — see appendAuditEvent's comment
// in server/db.js). Content is intact; repair = re-hash + re-link only, never
// payload alteration. All hashing logic lives in db.js's repairAuditChain();
// this CLI is a thin, safety-railed wrapper: liveness interlock, backup
// before any write, and restore-on-failure.
//
// Usage:
//   DB_FILE=… DB_KEY=… node scripts/repair-audit-chain.js [--apply] [--force]
//
//   (no --apply)  DRY RUN (default). Reports which audit-chain entries are
//                 broken. Makes NO changes — the live file is never touched.
//   --apply       (a) backs up DB_FILE -> DB_FILE.pre-repair-<ISO ts>
//                 (b) repairs the chain in memory
//                 (c) appends a 'chain_repaired' audit event (its save()
//                     persists both the repair and the event together)
//                 (d) re-verifies the chain
//                 On ANY failure after the backup is taken, restores the
//                 backup over DB_FILE and exits loudly — the live file is
//                 never left in a broken state.
//   --force       Skip the monitor-liveness probe before --apply. Use only if
//                 certain the monitor is stopped and the probe is unreliable.
//
// Env: DB_FILE, DB_KEY — both REQUIRED. Never defaults to server/greyline.json
//      (a missing/mistyped env var must never silently touch the real file).
//      MONITOR_PORT (default 3001) for the liveness probe.
//
// Prints no secrets — only seq lists and file paths. Exit codes: 0 ok/dry-run,
// 1 operational failure (nothing destructive happened), 2 usage error or a
// failure AFTER the backup was taken (restore was attempted — see output),
// 3 apply-mode refusal (defensive; unreachable via the normal CLI flow — the
// dry-run refuses first; nothing mutated).
//
// Note: requiring db.js runs its legacy company migration, which can save() on a
// legacy-shaped store (zero companies + free-text client company strings) — so a
// dry-run is not strictly write-free on such a store. No-op on the prod DB.
const fs = require('fs');
const path = require('path');
const net = require('net');

function die(code, msg) {
  console.error(`[repair-audit-chain] ${msg}`);
  process.exit(code);
}

// Probe whether anything is accepting TCP connections on host:port. Mirrors
// install/backup/greyline-rekey-db.js's liveness interlock: a still-running
// monitor's next save() would clobber our repair after we exit.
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

async function main() {
  const argv = process.argv.slice(2);
  let apply = false, force = false;
  for (const a of argv) {
    if (a === '--apply') apply = true;
    else if (a === '--force') force = true;
    else die(2, `unknown flag: ${a}\nusage: DB_FILE=… DB_KEY=… node scripts/repair-audit-chain.js [--apply] [--force]`);
  }

  if (!process.env.DB_FILE || !process.env.DB_KEY) {
    die(2, 'refusing to run: DB_FILE and DB_KEY must both be set explicitly ' +
      '(never defaults to server/greyline.json).\n' +
      'usage: DB_FILE=… DB_KEY=… node scripts/repair-audit-chain.js [--apply] [--force]');
  }

  // db.js reads DB_FILE/DB_KEY from process.env at require-time and loads the
  // store synchronously as a side effect of require().
  const db = require('../db.js');
  if (db.hasLoadFailed()) {
    die(1, `db.js failed to load ${process.env.DB_FILE} (bad DB_KEY, corrupt file, or schema-invalid) ` +
      '— refusing to run. See the [DB] warning above for the reason.');
  }

  const dry = db.repairAuditChain({ apply: false });
  if (dry.ok === false) {
    die(1, `refusing: ${dry.reason}`);
  }
  if (!dry.wouldRepair) {
    console.log('[repair-audit-chain] chain verifies ok already — nothing to repair.');
    process.exit(0);
  }
  console.log(`[repair-audit-chain] DRY RUN: ${dry.brokenCount} broken entr${dry.brokenCount === 1 ? 'y' : 'ies'}, ` +
    `seqs=[${dry.brokenSeqs.join(', ')}], firstBrokenSeq=${dry.firstBrokenSeq}`);

  if (!apply) {
    console.log('[repair-audit-chain] Dry run only (pass --apply to repair). Live file UNTOUCHED: ' + process.env.DB_FILE);
    process.exit(0);
  }

  // Liveness interlock — refuse before touching anything if the monitor
  // appears to still be running (its next save() would clobber the repair).
  const port = Number(process.env.MONITOR_PORT || 3001);
  if (!force) {
    const live = await probeListening('127.0.0.1', port, 1000);
    if (live) {
      die(1, `something is listening on 127.0.0.1:${port} — the monitor may still be running. ` +
        `Stop it (e.g. \`systemctl stop greyline-monitor\`), confirm nothing is on :${port}, then retry. ` +
        'Use --force ONLY if you are certain it is stopped and the probe is unreliable. Nothing written.');
    }
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${process.env.DB_FILE}.pre-repair-${ts}`;
  try {
    fs.copyFileSync(process.env.DB_FILE, backupPath);
  } catch (e) {
    die(1, `backup failed (${e.message}) — nothing changed, refusing to apply without a backup.`);
  }
  console.log(`[repair-audit-chain] backed up ${process.env.DB_FILE} -> ${backupPath}`);

  // From here on: ANY throw restores the backup over the live file before exiting.
  try {
    const result = db.repairAuditChain({ apply: true });
    if (result.ok === false) {
      // Unreachable in practice (the dry-run above already refused/exited on
      // the same chain), but guard it anyway: a refusal means NOTHING was
      // mutated or saved, so no restore is needed — just stop before the
      // appendAuditEvent below can persist anything.
      console.error(`[repair-audit-chain] refusing at apply time: ${result.reason} — nothing was changed. Backup retained at ${backupPath}.`);
      process.exit(3);
    }
    db.appendAuditEvent('chain_repaired', 'operator-tool', {
      brokenSeqs: result.brokenSeqs,
      cause: 'undefined-key payload serialization bug (fixed in commit 4ed304a)',
      contentPreserved: true,
      backupFile: path.basename(backupPath),
    });
    const final = db.verifyAuditChain();
    if (!final.ok) {
      throw new Error(`post-apply verify still broken at seq ${final.brokenAtSeq}`);
    }

    // Independent ON-DISK re-verify. db.js's save() swallows its own errors
    // (logs only, never throws — deliberate repo-wide best-effort convention),
    // so a disk-full/EACCES during appendAuditEvent's persist would leave
    // DB_FILE unrepaired while everything above (which checks only the
    // in-memory chain) looks fine. Re-read the file from disk through a
    // require-cache-purged fresh db.js (same DB_FILE/DB_KEY env → same
    // decrypt + load path the monitor itself will use) and re-run the chain
    // verification against what is ACTUALLY on disk. Any failure here is
    // treated exactly like a repair failure: throw → restore backup → exit 2.
    delete require.cache[require.resolve('../db.js')];
    const dbFresh = require('../db.js');
    if (dbFresh.hasLoadFailed()) {
      throw new Error('on-disk re-read failed after apply (file unreadable/undecryptable) — the final persist likely failed');
    }
    const onDisk = dbFresh.verifyAuditChain();
    if (!onDisk.ok) {
      throw new Error(`ON-DISK chain still broken at seq ${onDisk.brokenAtSeq} after apply — the final persist likely failed silently (disk full / permissions?)`);
    }
    const freshChain = dbFresh.getAuditChain();
    const freshHead = freshChain[freshChain.length - 1];
    if (!freshHead || freshHead.type !== 'chain_repaired') {
      throw new Error('ON-DISK chain lacks the chain_repaired head event after apply — the final persist likely failed silently');
    }

    console.log(`[repair-audit-chain] APPLIED — repaired through seq ${result.repairedThroughSeq}. Final verify: ok=${final.ok}; on-disk re-verify: ok.`);
    console.log(`[repair-audit-chain] dropped ${result.droppedLocalAnchors} stale local anchor(s) at seq >= first broken ` +
      '(their commitments were to pre-repair hashes; the degraded PSR-unreachable verify path reads this cache).' +
      (result.droppedCheckpointAttestations ? ` Also dropped ${result.droppedCheckpointAttestations} stale checkpoint attestation(s).` : ''));
    console.log(`[repair-audit-chain] Backup retained at ${backupPath} — delete once the monitor is confirmed healthy.`);
  } catch (e) {
    console.error(`[repair-audit-chain] APPLY FAILED (${e.message}) — restoring backup over the live file.`);
    try {
      fs.copyFileSync(backupPath, process.env.DB_FILE);
      console.error(`[repair-audit-chain] RESTORED ${process.env.DB_FILE} from ${backupPath}. Live file is back to its pre-repair state.`);
    } catch (restoreErr) {
      console.error(`[repair-audit-chain] RESTORE ALSO FAILED (${restoreErr.message}) — MANUALLY copy ` +
        `${backupPath} -> ${process.env.DB_FILE} before starting the monitor.`);
    }
    process.exit(2);
  }
}

main().catch((e) => die(1, `unexpected error: ${e && e.message ? e.message : e}`));
