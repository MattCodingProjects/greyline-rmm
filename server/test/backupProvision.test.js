import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const bp = require('../backupProvision.js');

describe('buildRepoUrl', () => {
  it('builds the s3 restic repo url', () => {
    expect(bp.buildRepoUrl('acct.r2.cloudflarestorage.com', 'cust-a'))
      .toBe('s3:https://acct.r2.cloudflarestorage.com/cust-a');
  });
});

describe('mergeSecrets', () => {
  it('adds this client without clobbering other clients', () => {
    const out = bp.mergeSecrets({ 'other-1': { repoUrl: 'x' } }, 'dev-1', { repoUrl: 'y', resticPassword: 'p' });
    expect(out['other-1']).toEqual({ repoUrl: 'x' });
    expect(out['dev-1']).toEqual({ repoUrl: 'y', resticPassword: 'p' });
  });
  it('replaces this client on re-provision', () => {
    const out = bp.mergeSecrets({ 'dev-1': { repoUrl: 'old' } }, 'dev-1', { repoUrl: 'new' });
    expect(out['dev-1']).toEqual({ repoUrl: 'new' });
  });
});

describe('resticInitIsSuccess', () => {
  it('true on exit 0', () => expect(bp.resticInitIsSuccess({ exitCode: 0 })).toBe(true));
  it('true when already initialized (idempotent)', () => {
    expect(bp.resticInitIsSuccess({ exitCode: 1, stderr: 'Fatal: config file already exists' })).toBe(true);
    expect(bp.resticInitIsSuccess({ exitCode: 1, stderr: 'repository master key and config already initialized' })).toBe(true);
  });
  it('false on a real failure', () => {
    expect(bp.resticInitIsSuccess({ exitCode: 1, stderr: 'Fatal: unable to open config file: network error' })).toBe(false);
  });
});

describe('isInsecureFileMode (B1 — details file must not be group/world readable)', () => {
  it('flags group- or world-readable modes', () => {
    expect(bp.isInsecureFileMode(0o640)).toBe(true);   // group read
    expect(bp.isInsecureFileMode(0o604)).toBe(true);   // world read
    expect(bp.isInsecureFileMode(0o666)).toBe(true);
  });
  it('accepts owner-only modes', () => {
    expect(bp.isInsecureFileMode(0o600)).toBe(false);
    expect(bp.isInsecureFileMode(0o400)).toBe(false);
  });
});

describe('provisionClientBackup (orchestration)', () => {
  function deps(overrides = {}) {
    const calls = { restic: [], written: null, patched: null };
    return {
      calls,
      clientExists: () => true,
      runRestic: async (argv, env) => { calls.restic.push({ argv, env }); return { exitCode: 0 }; },
      readSecrets: async () => ({ 'other-1': { repoUrl: 'z' } }),
      writeSecrets: async (obj) => { calls.written = obj; },
      patchProfile: async (id, profile) => { calls.patched = { id, profile }; },
      ...overrides,
    };
  }
  const r2 = { endpoint: 'acct.r2.cloudflarestorage.com', bucket: 'cust-a', resticPassword: 'pw', r2KeyId: 'k', r2Secret: 's' };

  it('inits restic, writes merged secrets, enables backupProfile', async () => {
    const d = deps();
    const out = await bp.provisionClientBackup({ clientId: 'dev-1', r2, paths: ['C:\\Users'], deps: d });
    expect(out).toEqual({ repoUrl: 's3:https://acct.r2.cloudflarestorage.com/cust-a', endpoint: r2.endpoint, bucket: r2.bucket });
    expect(d.calls.restic[0].argv).toEqual(['restic', 'init']);
    expect(d.calls.restic[0].env.RESTIC_REPOSITORY).toBe(out.repoUrl);
    expect(d.calls.written['other-1']).toEqual({ repoUrl: 'z' });        // preserved
    expect(d.calls.written['dev-1'].repoUrl).toBe(out.repoUrl);
    expect(d.calls.patched).toEqual({ id: 'dev-1', profile: { enabled: true, level: 'data', paths: ['C:\\Users'], repoId: 'dev-1' } });
  });

  it('throws for an unknown client (nothing written/patched)', async () => {
    const d = deps({ clientExists: () => false });
    await expect(bp.provisionClientBackup({ clientId: 'ghost', r2, deps: d })).rejects.toThrow(/not found/);
    expect(d.calls.written).toBeNull();
    expect(d.calls.patched).toBeNull();
  });

  it('throws (and stops) when restic init fails', async () => {
    const d = deps({ runRestic: async () => ({ exitCode: 1, stderr: 'network error' }) });
    await expect(bp.provisionClientBackup({ clientId: 'dev-1', r2, deps: d })).rejects.toThrow(/restic init failed/);
    expect(d.calls.written).toBeNull();
  });

  it('throws on incomplete r2 details', async () => {
    const d = deps();
    await expect(bp.provisionClientBackup({ clientId: 'dev-1', r2: { endpoint: 'e', bucket: 'b' }, deps: d })).rejects.toThrow(/incomplete/);
  });
});
