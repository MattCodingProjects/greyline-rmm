import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let secrets;
beforeAll(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-bsec-'));
  const file = path.join(dir, 'backup-secrets.json');
  fs.writeFileSync(file, JSON.stringify({ 'cl-1': { repoUrl: 's3:r2/cl-1', resticPassword: 'pw', r2KeyId: 'k', r2Secret: 's' } }));
  process.env.BACKUP_SECRETS_FILE = file;
  delete require.cache[require.resolve('../backupSecrets.js')];
  secrets = require('../backupSecrets.js');
});

describe('backupSecrets', () => {
  it('returns per-client credentials', () => {
    expect(secrets.getBackupSecrets('cl-1')).toEqual({ repoUrl: 's3:r2/cl-1', resticPassword: 'pw', r2KeyId: 'k', r2Secret: 's' });
  });
  it('returns null for an unknown client', () => {
    expect(secrets.getBackupSecrets('nope')).toBeNull();
  });
  it('returns null when no secrets file is configured', () => {
    secrets._resetForTests();
    const saved = process.env.BACKUP_SECRETS_FILE;
    delete process.env.BACKUP_SECRETS_FILE;
    expect(secrets.getBackupSecrets('cl-1')).toBeNull();
    process.env.BACKUP_SECRETS_FILE = saved;
    secrets._resetForTests();
  });
});
