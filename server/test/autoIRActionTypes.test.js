import { describe, it, expect } from 'vitest';
import { validateActionPayload } from '../middleware/validateActionPayload.js';
import { ACTION_META } from '../data/actionMeta.js';

describe('SP-C action types', () => {
  it('ransomware_rescan accepts empty payload', () => {
    expect(validateActionPayload('ransomware_rescan', {})).toEqual({ ok: true });
  });
  it('backup_restore_in_place requires a snapshotId', () => {
    expect(validateActionPayload('backup_restore_in_place', {}).ok).toBe(false);
  });
  it('backup_restore_in_place accepts a valid snapshotId', () => {
    expect(validateActionPayload('backup_restore_in_place', { snapshotId: 'ab12cd34' }).ok).toBe(true);
  });
  it('backup_restore_in_place rejects "latest"', () => {
    expect(validateActionPayload('backup_restore_in_place', { snapshotId: 'latest' }).ok).toBe(false);
  });
  it('backup_restore_in_place rejects "LATEST" and mixed-case variants (Fix 3)', () => {
    expect(validateActionPayload('backup_restore_in_place', { snapshotId: 'LATEST' }).ok).toBe(false);
    expect(validateActionPayload('backup_restore_in_place', { snapshotId: 'Latest' }).ok).toBe(false);
  });
  it('backup_restore_in_place rejects extra keys', () => {
    expect(validateActionPayload('backup_restore_in_place', { snapshotId: 'ab12cd34', target: '/etc' }).ok).toBe(false);
  });
  it('exposes actionMeta for both', () => {
    expect(ACTION_META.backup_restore_in_place).toMatchObject({ readOnly: false, reversible: false, blastRadius: 'high' });
    expect(ACTION_META.ransomware_rescan).toMatchObject({ readOnly: true, blastRadius: 'low' });
  });
});
