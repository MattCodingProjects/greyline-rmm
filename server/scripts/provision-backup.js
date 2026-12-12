#!/usr/bin/env node
// SP-1 client-backup provisioning (monitor side). Run on the VPS from server/.
//
//   node scripts/provision-backup.js <clientId> <r2-details.json> [--paths C:\\Users,C:\\Data]
//
// <r2-details.json> (keep it off argv/history; delete after): {
//   "endpoint": "<acct>.r2.cloudflarestorage.com", "bucket": "<bucket>",
//   "resticPassword": "...", "r2KeyId": "...", "r2Secret": "..." }
//
// Enabling backupProfile uses an authenticated PATCH to the RUNNING server (never a
// direct DB write — avoids the concurrent-writer race). Provide the operator's session
// cookie via PROVISION_SID + SERVER_URL env; without it, secrets+restic are still done
// and the script prints the one manual step (toggle backups in the dashboard).
//
// After this, run the PSR descriptor step (printed at the end) to pin the repo (C1).
require('dotenv').config();
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const db = require('../db.js');
const provision = require('../backupProvision.js');

function die(msg) { console.error(`[provision-backup] ${msg}`); process.exit(1); }

async function main() {
  const [clientId, detailsFile] = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const pathsArg = (process.argv.find(a => a.startsWith('--paths=')) || '').split('=')[1];
  if (!clientId || !detailsFile) die('usage: provision-backup.js <clientId> <r2-details.json> [--paths=a,b]');
  const secretsFile = process.env.BACKUP_SECRETS_FILE;
  if (!secretsFile) die('BACKUP_SECRETS_FILE is not set in the environment/.env');

  // B1: refuse a group/world-readable details file (holds plaintext R2 + restic creds).
  // Skip the check on Windows, where POSIX mode bits are not meaningful.
  if (process.platform !== 'win32') {
    let st;
    try { st = fs.statSync(detailsFile); }
    catch (e) { die(`could not stat ${detailsFile}: ${e.message}`); }
    if (provision.isInsecureFileMode(st.mode)) {
      die(`${detailsFile} is group/world-readable (mode ${(st.mode & 0o777).toString(8)}). `
        + `Run: chmod 600 ${detailsFile}  (or recreate it under 'umask 077').`);
    }
  }

  let r2;
  try { r2 = JSON.parse(fs.readFileSync(detailsFile, 'utf8')); }
  catch (e) { die(`could not read/parse ${detailsFile}: ${e.message}`); }
  const paths = pathsArg ? pathsArg.split(',').map(s => s.trim()).filter(Boolean) : (r2.paths || []);

  let profileEnabled = false;
  const deps = {
    clientExists: (id) => !!db.getClient(id),
    runRestic: async (argv, env) => {
      const r = spawnSync(argv[0], argv.slice(1), { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 120000 });
      if (r.error) return { exitCode: 1, stderr: r.error.message };
      return { exitCode: r.status ?? 1, stderr: r.stderr || '' };
    },
    readSecrets: async () => { try { return JSON.parse(fs.readFileSync(secretsFile, 'utf8')); } catch { return {}; } },
    writeSecrets: async (obj) => {
      // B3: unpredictable temp name + exclusive create (wx) so a pre-planted symlink/temp
      // at a guessable path can't be followed or clobbered mid-write.
      const rand = crypto.randomBytes(8).toString('hex');
      const tmp = path.join(path.dirname(secretsFile) || '.', `.secrets-${rand}.tmp`);
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, secretsFile);
      try { fs.chmodSync(secretsFile, 0o600); } catch { /* best-effort */ }
    },
    patchProfile: async (id, profile) => {
      const sid = process.env.PROVISION_SID;
      const serverUrl = process.env.SERVER_URL || 'http://127.0.0.1:3001';
      if (!sid) return; // no session → leave profileEnabled=false, instruct the operator
      const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/clients/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: `sid=${sid}` },
        body: JSON.stringify({ backupProfile: profile }),
      });
      if (!res.ok) throw new Error(`backupProfile PATCH failed: HTTP ${res.status} ${await res.text()}`);
      profileEnabled = true;
    },
  };

  // B2: serialize the read-merge-write of the shared secrets file across concurrent runs.
  // Exclusive-create lock (wx); a stale lock (>2 min old) is reclaimed, else we bail.
  const lockFile = `${secretsFile}.lock`;
  let lockFd;
  try {
    lockFd = fs.openSync(lockFile, 'wx');
  } catch (e) {
    if (e.code === 'EEXIST') {
      let stale = false;
      try { stale = (Date.now() - fs.statSync(lockFile).mtimeMs) > 120000; } catch { /* treat as not stale */ }
      if (!stale) die(`another provision run holds ${lockFile}; retry when it finishes (or delete it if stale).`);
      try { fs.unlinkSync(lockFile); lockFd = fs.openSync(lockFile, 'wx'); }
      catch (e2) { die(`could not reclaim stale lock ${lockFile}: ${e2.message}`); }
    } else {
      die(`could not acquire lock ${lockFile}: ${e.message}`);
    }
  }

  let out;
  try {
    out = await provision.provisionClientBackup({ clientId, r2, paths, deps });
  } finally {
    try { fs.closeSync(lockFd); fs.unlinkSync(lockFile); } catch { /* best-effort */ }
  }
  console.log(`[provision-backup] OK: restic repo initialized + secrets stored for ${clientId}`);
  console.log(`  repo: ${out.repoUrl}`);
  console.log(`  backupProfile: ${profileEnabled ? 'enabled via API' : 'NOT enabled — set PROVISION_SID, or toggle backups for this device in the dashboard'}`);
  console.log('\nNEXT (on PSR) — pin the repo for the agent (C1):');
  console.log(`  python scripts/provision_backup_descriptor.py ${clientId} '${out.endpoint}' '${out.bucket}'`);
}

main().catch((e) => die(e.message));
