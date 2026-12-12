import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { validateActionPayload } = require('../middleware/validateActionPayload.js');
const { ACTION_META } = require('../data/actionMeta.js');

describe('restore action payload validation', () => {
  it('accepts backup_snapshots with empty payload', () => {
    expect(validateActionPayload('backup_snapshots', {}).ok).toBe(true);
  });
  it('accepts a valid snapshotId and latest', () => {
    expect(validateActionPayload('backup_restore', { snapshotId: 'ab12cd' }).ok).toBe(true);
    expect(validateActionPayload('backup_test_restore', { snapshotId: 'latest' }).ok).toBe(true);
    expect(validateActionPayload('backup_restore', {}).ok).toBe(true); // defaults to latest agent-side
  });
  it('rejects a bogus snapshotId and any target field', () => {
    expect(validateActionPayload('backup_restore', { snapshotId: 'bad id!' }).ok).toBe(false);
    expect(validateActionPayload('backup_restore', { target: '/etc' }).ok).toBe(false);
  });
  it('has meta entries with correct blast radius', () => {
    expect(ACTION_META.backup_snapshots).toMatchObject({ readOnly: true, blastRadius: 'low' });
    expect(ACTION_META.backup_restore).toMatchObject({ readOnly: false, blastRadius: 'medium' });
  });
});
