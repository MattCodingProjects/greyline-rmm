// Server-side backup retention prune for all enabled client restic repos.
//
// Security model: the agent uses APPEND-ONLY R2 credentials (backupSecrets.js)
// and can never delete backups. Only this script, using separate DELETE-capable
// credentials (backupPruneSecrets.js), may run `restic forget --prune`.
//
// The module is split into a pure, testable core (pruneRepo, pruneAll) and a
// thin main() that wires in db.js + the delete-secrets loader. This lets tests
// exercise the real restic binary without touching the database or secret files.
const { execFileSync } = require('node:child_process');

/**
 * Run `restic forget --prune` against one repo.
 *
 * Pure w.r.t. config — caller supplies all credentials and retention values.
 * The `runner` parameter exists so tests can observe calls; production always
 * uses the default which invokes the real restic binary.
 *
 * @param {{ repoUrl: string, password: string, env?: object, retention: { daily: number, weekly: number, monthly: number } }} cfg
 * @param {Function} [runner]
 * @returns {{ ok: boolean, stdout?: string, error?: string }}
 */
function pruneRepo({ repoUrl, password, env = {}, retention }, runner = _defaultRunner) {
  const r = retention || {};
  const total = (Number(r.daily) || 0) + (Number(r.weekly) || 0) + (Number(r.monthly) || 0);
  if (total <= 0) {
    return {
      ok: false,
      error: 'refusing prune: retention policy is empty (all keep-counts zero or missing) — this would delete every snapshot',
    };
  }

  const args = [
    'forget',
    '--keep-daily',   String(r.daily),
    '--keep-weekly',  String(r.weekly),
    '--keep-monthly', String(r.monthly),
    '--prune',  // required — this is what actually reclaims storage
  ];
  return runner({ repoUrl, password, env, args });
}

/**
 * Default runner: executes restic as a child process.
 * @private
 */
function _defaultRunner({ repoUrl, password, env, args }) {
  try {
    const out = execFileSync('restic', args, {
      env: {
        ...process.env,
        ...env,
        RESTIC_REPOSITORY: repoUrl,
        RESTIC_PASSWORD:   password,
      },
      encoding: 'utf8',
      timeout: 30 * 60 * 1000, // 30 min — large repos can be slow
    });
    return { ok: true, stdout: out };
  } catch (e) {
    return {
      ok: false,
      error: ((e.stderr || e.message || 'restic forget failed').toString()).slice(0, 1000),
    };
  }
}

/**
 * Iterate all clients, prune each enabled repo that has DELETE credentials.
 *
 * All dependencies are injected so this function is fully unit-testable without
 * hitting the database, filesystem, or the real restic binary.
 *
 * @param {{ clients: object[], getDeleteSecrets: Function, prune?: Function, log?: Function }}
 * @returns {Array<{ clientId: string, ok?: boolean, skipped?: boolean, error?: string }>}
 */
function pruneAll({ clients, getDeleteSecrets, prune = pruneRepo, log = console.log }) {
  const results = [];

  for (const c of clients) {
    if (!c.backupProfile?.enabled) continue; // disabled — skip entirely, no result entry

    const repoId = c.backupProfile.repoId || c.id;
    // Try repoId first, fall back to client id (covers the no-repoId case).
    const creds = getDeleteSecrets(repoId) || getDeleteSecrets(c.id);

    if (!creds) {
      log(`[prune] no delete-creds for ${c.id}; skipping`);
      results.push({ clientId: c.id, skipped: true });
      continue;
    }

    const ret = c.backupProfile.retention;
    if (!ret || typeof ret !== 'object') {
      log(`[prune] ${c.id}: missing/invalid retention — skipping`);
      results.push({ clientId: c.id, skipped: true, error: 'missing retention' });
      continue;
    }

    const r = prune({
      repoUrl:   creds.repoUrl,
      password:  creds.resticPassword,
      env: {
        AWS_ACCESS_KEY_ID:     creds.r2KeyId,
        AWS_SECRET_ACCESS_KEY: creds.r2Secret,
      },
      retention: c.backupProfile.retention,
    });

    log(`[prune] ${c.id}: ${r.ok ? 'ok' : 'FAILED ' + r.error}`);
    results.push({ clientId: c.id, ok: r.ok, error: r.error });
  }

  return results;
}

/**
 * Entry point when run directly (e.g. from cron/systemd).
 * Wires in the real db.js + delete-secrets loader, then exits non-zero if any
 * prune failed.
 */
function main() {
  const db = require('../db.js');
  const { getPruneSecrets } = require('./backupPruneSecrets.js');
  const clients = db.getAllClients();
  const results = pruneAll({ clients, getDeleteSecrets: getPruneSecrets });
  const failed = results.filter(r => r.ok === false);
  if (failed.length) {
    console.error(`[prune] ${failed.length} repo(s) failed:`, failed.map(f => f.clientId).join(', '));
    process.exitCode = 1;
  } else {
    console.log(`[prune] done — ${results.length} repo(s) processed, 0 failures`);
  }
}

if (require.main === module) main();

module.exports = { pruneRepo, pruneAll, _defaultRunner };
