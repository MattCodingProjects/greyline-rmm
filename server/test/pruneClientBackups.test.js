import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function hasRestic() {
  try { execFileSync('restic', ['version'], { stdio: 'ignore' }); return true; }
  catch { return false; }
}

// ── Real-restic integration tests ─────────────────────────────────────────

describe('pruneRepo (real restic)', () => {
  if (!hasRestic()) {
    it.skip('restic not installed — skipping real-repo prune test', () => {});
    return;
  }

  let repoDir, repoUrl;
  const PW = 'testpw-greyline-prune';

  beforeAll(() => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-prune-'));
    repoDir = path.join(tmp, 'repo');
    repoUrl = repoDir;
    const env = { ...process.env, RESTIC_REPOSITORY: repoUrl, RESTIC_PASSWORD: PW };

    execFileSync('restic', ['init'], { env, stdio: 'ignore' });

    // Create 3 snapshots of a small dir so forget has something to act on.
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    for (let i = 0; i < 3; i++) {
      fs.writeFileSync(path.join(data, 'f.txt'), `hello ${i}`);
      execFileSync('restic', ['backup', data], { env, stdio: 'ignore' });
    }
  });

  it('runs forget --prune and keeps within the retention policy', () => {
    const { pruneRepo } = require('../scripts/pruneClientBackups.js');
    const resticEnv = { ...process.env, RESTIC_REPOSITORY: repoUrl, RESTIC_PASSWORD: PW };

    const before = JSON.parse(
      execFileSync('restic', ['snapshots', '--json'], { env: resticEnv, encoding: 'utf8' })
    ).length;

    const r = pruneRepo({
      repoUrl,
      password: PW,
      env: {},
      retention: { daily: 1, weekly: 1, monthly: 1 },
    });

    expect(r.ok).toBe(true);

    const after = JSON.parse(
      execFileSync('restic', ['snapshots', '--json'], { env: resticEnv, encoding: 'utf8' })
    ).length;

    // At most as many snapshots as before (forget prunes down to the policy).
    expect(after).toBeLessThanOrEqual(before);
    // At least 1 snapshot remains (keep-daily 1 retains the most recent).
    expect(after).toBeGreaterThanOrEqual(1);
  });

  it('reports ok:false on a bad/non-existent repo', () => {
    const { pruneRepo } = require('../scripts/pruneClientBackups.js');
    const r = pruneRepo({
      repoUrl: path.join(repoDir, 'nonexistent'),
      password: PW,
      env: {},
      retention: { daily: 1, weekly: 1, monthly: 1 },
    });

    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

// ── pruneRepo retention-guard tests ──────────────────────────────────────

describe('pruneRepo retention guard', () => {
  it('returns ok:false without calling restic when all keep-counts are zero', () => {
    const { pruneRepo } = require('../scripts/pruneClientBackups.js');
    // Use a runner that would fail the test if invoked — proving restic is never called.
    const shouldNotBeCalled = () => { throw new Error('restic was invoked but should not have been'); };

    const r = pruneRepo(
      { repoUrl: '/nonexistent', password: 'x', env: {}, retention: { daily: 0, weekly: 0, monthly: 0 } },
      shouldNotBeCalled,
    );

    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/refusing prune/);
    expect(r.error).toMatch(/empty/);
  });

  it('returns ok:false without calling restic when retention is undefined', () => {
    const { pruneRepo } = require('../scripts/pruneClientBackups.js');
    const shouldNotBeCalled = () => { throw new Error('restic was invoked but should not have been'); };

    const r = pruneRepo(
      { repoUrl: '/nonexistent', password: 'x', env: {}, retention: undefined },
      shouldNotBeCalled,
    );

    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/refusing prune/);
  });

  it('returns ok:false without throwing when retention is null', () => {
    const { pruneRepo } = require('../scripts/pruneClientBackups.js');
    const shouldNotBeCalled = () => { throw new Error('restic was invoked but should not have been'); };

    expect(() => {
      const r = pruneRepo(
        { repoUrl: '/nonexistent', password: 'x', env: {}, retention: null },
        shouldNotBeCalled,
      );
      expect(r.ok).toBe(false);
    }).not.toThrow();
  });
});

// ── Injected/unit tests for pruneAll ─────────────────────────────────────

describe('pruneAll (injected)', () => {
  it('prunes only enabled clients and skips those without delete-creds', () => {
    const { pruneAll } = require('../scripts/pruneClientBackups.js');
    const calls = [];

    const clients = [
      {
        id: 'a',
        backupProfile: {
          enabled: true,
          retention: { daily: 30, weekly: 12, monthly: 12 },
          repoId: 'a',
        },
      },
      {
        id: 'b',
        backupProfile: { enabled: false },
      },
      {
        id: 'c',
        backupProfile: {
          enabled: true,
          retention: { daily: 7, weekly: 4, monthly: 3 },
          repoId: 'c',
        }, // no creds — should be skipped
      },
    ];

    const getDeleteSecrets = (id) =>
      id === 'a'
        ? { repoUrl: 'r', resticPassword: 'p', r2KeyId: 'k', r2Secret: 's' }
        : null;

    const results = pruneAll({
      clients,
      getDeleteSecrets,
      prune: (cfg) => { calls.push(cfg); return { ok: true }; },
      log: () => {},
    });

    // Only client 'a' has creds and is enabled — it should be pruned.
    expect(calls).toHaveLength(1);
    expect(calls[0].retention).toEqual({ daily: 30, weekly: 12, monthly: 12 });
    expect(calls[0].repoUrl).toBe('r');
    expect(calls[0].password).toBe('p');

    // Disabled clients don't appear in results at all.
    expect(results.find(r => r.clientId === 'b')).toBeUndefined();

    // Enabled-but-no-creds is skipped (with a flag).
    const cResult = results.find(r => r.clientId === 'c');
    expect(cResult).toBeDefined();
    expect(cResult.skipped).toBe(true);
  });

  it('records ok:false when prune returns failure', () => {
    const { pruneAll } = require('../scripts/pruneClientBackups.js');

    const clients = [
      {
        id: 'x',
        backupProfile: {
          enabled: true,
          retention: { daily: 7, weekly: 4, monthly: 3 },
          repoId: 'x',
        },
      },
    ];

    const getDeleteSecrets = () => ({ repoUrl: 'r', resticPassword: 'p', r2KeyId: 'k', r2Secret: 's' });

    const results = pruneAll({
      clients,
      getDeleteSecrets,
      prune: () => ({ ok: false, error: 'restic exploded' }),
      log: () => {},
    });

    expect(results[0].ok).toBe(false);
    expect(results[0].error).toBe('restic exploded');
  });

  it('skips client with missing retention rather than crashing the run', () => {
    const { pruneAll } = require('../scripts/pruneClientBackups.js');
    const calls = [];

    const clients = [
      {
        id: 'good',
        backupProfile: {
          enabled: true,
          retention: { daily: 7, weekly: 4, monthly: 3 },
          repoId: 'good',
        },
      },
      {
        id: 'bad',
        backupProfile: {
          enabled: true,
          // retention deliberately absent — simulates corrupted/legacy record
          repoId: 'bad',
        },
      },
    ];

    const getDeleteSecrets = (id) =>
      ({ repoUrl: 'r', resticPassword: 'p', r2KeyId: 'k', r2Secret: 's' });

    const results = pruneAll({
      clients,
      getDeleteSecrets,
      prune: (cfg) => { calls.push(cfg); return { ok: true }; },
      log: () => {},
    });

    // The bad client is skipped — not pruned.
    expect(calls).toHaveLength(1);
    expect(calls[0].retention).toEqual({ daily: 7, weekly: 4, monthly: 3 });

    // The bad client's result is present with skipped:true.
    const badResult = results.find(r => r.clientId === 'bad');
    expect(badResult).toBeDefined();
    expect(badResult.skipped).toBe(true);
    expect(badResult.error).toBe('missing retention');

    // The good client was still processed (one bad record doesn't crash the run).
    const goodResult = results.find(r => r.clientId === 'good');
    expect(goodResult).toBeDefined();
    expect(goodResult.ok).toBe(true);
  });

  it('falls back to client.id when backupProfile.repoId is absent', () => {
    const { pruneAll } = require('../scripts/pruneClientBackups.js');
    const calls = [];

    const clients = [
      {
        id: 'fallback-id',
        backupProfile: {
          enabled: true,
          retention: { daily: 7, weekly: 4, monthly: 3 },
          // no repoId — should fall back to client.id
        },
      },
    ];

    const getDeleteSecrets = (id) =>
      id === 'fallback-id'
        ? { repoUrl: 'rr', resticPassword: 'pp', r2KeyId: 'kk', r2Secret: 'ss' }
        : null;

    pruneAll({
      clients,
      getDeleteSecrets,
      prune: (cfg) => { calls.push(cfg); return { ok: true }; },
      log: () => {},
    });

    expect(calls).toHaveLength(1);
  });
});

// ── backupPruneSecrets loader unit tests ─────────────────────────────────

describe('backupPruneSecrets', () => {
  let pruneSecrets;

  beforeAll(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-prune-sec-'));
    const file = path.join(dir, 'backup-prune-secrets.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        'cl-1': { repoUrl: 's3:r2/cl-1', resticPassword: 'pw', r2KeyId: 'dk', r2Secret: 'ds' },
      })
    );
    process.env.BACKUP_PRUNE_SECRETS_FILE = file;
    delete require.cache[require.resolve('../scripts/backupPruneSecrets.js')];
    pruneSecrets = require('../scripts/backupPruneSecrets.js');
  });

  it('returns per-client delete credentials', () => {
    expect(pruneSecrets.getPruneSecrets('cl-1')).toEqual({
      repoUrl: 's3:r2/cl-1',
      resticPassword: 'pw',
      r2KeyId: 'dk',
      r2Secret: 'ds',
    });
  });

  it('returns null for an unknown client', () => {
    expect(pruneSecrets.getPruneSecrets('nope')).toBeNull();
  });

  it('returns null when no prune secrets file is configured', () => {
    pruneSecrets._resetForTests();
    const saved = process.env.BACKUP_PRUNE_SECRETS_FILE;
    delete process.env.BACKUP_PRUNE_SECRETS_FILE;
    expect(pruneSecrets.getPruneSecrets('cl-1')).toBeNull();
    process.env.BACKUP_PRUNE_SECRETS_FILE = saved;
    pruneSecrets._resetForTests();
  });

  it('uses a separate env var from BACKUP_SECRETS_FILE (behavioral)', () => {
    // Prove that the two loaders read different files and return different credentials —
    // not just that the env-var names differ. This catches any future conflation where
    // one loader accidentally reads the other's file.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-sep-'));

    // Write two credential files with distinct values.
    const pruneFile   = path.join(dir, 'prune-creds.json');
    const backupFile  = path.join(dir, 'backup-creds.json');
    fs.writeFileSync(pruneFile,  JSON.stringify({ 'cl-1': { repoUrl: 'prune-url',  resticPassword: 'prune-pw',  r2KeyId: 'prune-key',  r2Secret: 'prune-secret'  } }));
    fs.writeFileSync(backupFile, JSON.stringify({ 'cl-1': { repoUrl: 'backup-url', resticPassword: 'backup-pw', r2KeyId: 'backup-key', r2Secret: 'backup-secret' } }));

    // Point each loader at its own file and reload from scratch.
    process.env.BACKUP_PRUNE_SECRETS_FILE  = pruneFile;
    process.env.BACKUP_SECRETS_FILE        = backupFile;

    delete require.cache[require.resolve('../scripts/backupPruneSecrets.js')];
    delete require.cache[require.resolve('../backupSecrets.js')];
    const freshPrune  = require('../scripts/backupPruneSecrets.js');
    const freshBackup = require('../backupSecrets.js');

    const pruneCreds  = freshPrune.getPruneSecrets('cl-1');
    const backupCreds = freshBackup.getBackupSecrets('cl-1');

    // Each loader must return its own distinct credentials.
    expect(pruneCreds.repoUrl).toBe('prune-url');
    expect(backupCreds.repoUrl).toBe('backup-url');
    expect(pruneCreds.repoUrl).not.toBe(backupCreds.repoUrl);
    expect(pruneCreds.r2KeyId).not.toBe(backupCreds.r2KeyId);

    // Also assert the env-var names themselves differ (belt-and-suspenders).
    expect('BACKUP_PRUNE_SECRETS_FILE').not.toBe('BACKUP_SECRETS_FILE');

    // Cleanup: reset both loaders so they don't poison subsequent tests.
    freshPrune._resetForTests();
    freshBackup._resetForTests();
  });
});
