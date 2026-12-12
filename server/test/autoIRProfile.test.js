import { it, describe, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, buildAgentConfig, validatePatch;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-autoirprofile-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-autoirprofile';
  process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../index.js', '../routes/clients.js']) {
    try { delete require.cache[require.resolve(m)]; } catch {}
  }
  db = require('../db.js');
  ({ buildAgentConfig } = require('../index.js'));
  ({ validatePatch } = require('../routes/clients.js'));
  db.upsertClient({ id: 'dev-1', name: 'D1', status: 'online' });
});

describe('validatePatch — autoIRProfile', () => {
  it('accepts { enabled: true } and defaults killEncryptor to true', () => {
    const result = validatePatch({ autoIRProfile: { enabled: true } });
    expect(result.error).toBeUndefined();
    expect(result.autoIRProfile).toEqual({ enabled: true, killEncryptor: true });
  });

  it('accepts { enabled: false, killEncryptor: false }', () => {
    const result = validatePatch({ autoIRProfile: { enabled: false, killEncryptor: false } });
    expect(result.error).toBeUndefined();
    expect(result.autoIRProfile).toEqual({ enabled: false, killEncryptor: false });
  });

  it('applies explicit killEncryptor: false (does not default over it)', () => {
    const result = validatePatch({ autoIRProfile: { enabled: true, killEncryptor: false } });
    expect(result.autoIRProfile).toEqual({ enabled: true, killEncryptor: false });
  });

  it('accepts null to clear the profile', () => {
    const result = validatePatch({ autoIRProfile: null });
    expect(result.error).toBeUndefined();
    expect(result.autoIRProfile).toBeNull();
  });

  it('rejects a string value', () => {
    const result = validatePatch({ autoIRProfile: 'bad' });
    expect(result.error).toMatch(/autoIRProfile must be an object or null/i);
  });

  it('rejects an array value', () => {
    const result = validatePatch({ autoIRProfile: [{ enabled: true }] });
    expect(result.error).toMatch(/autoIRProfile must be an object or null/i);
  });

  it('passes through unrelated fields alongside autoIRProfile', () => {
    const result = validatePatch({ name: 'my-device', autoIRProfile: { enabled: true } });
    expect(result.error).toBeUndefined();
    expect(result.name).toBe('my-device');
    expect(result.autoIRProfile).toEqual({ enabled: true, killEncryptor: true });
  });

  // F2 regression: the restore-autonomy fields MUST survive the sanitizer. PSR's
  // SP-C eligibility gate reads autoRestore/restoreAutonomy/holdIsolationForHuman/
  // snapshotOnsetMarginMinutes from the forwarded alert payload; dropping them here
  // makes the entire autonomous-restore path un-triggerable end-to-end.
  it('preserves autoRestore when provided', () => {
    const result = validatePatch({ autoIRProfile: { enabled: true, autoRestore: true } });
    expect(result.autoIRProfile.autoRestore).toBe(true);
  });

  it('preserves restoreAutonomy, normalizing to gated|auto', () => {
    expect(validatePatch({ autoIRProfile: { enabled: true, restoreAutonomy: 'auto' } }).autoIRProfile.restoreAutonomy).toBe('auto');
    expect(validatePatch({ autoIRProfile: { enabled: true, restoreAutonomy: 'gated' } }).autoIRProfile.restoreAutonomy).toBe('gated');
    // Any unrecognized value falls back to the safe 'gated'.
    expect(validatePatch({ autoIRProfile: { enabled: true, restoreAutonomy: 'yolo' } }).autoIRProfile.restoreAutonomy).toBe('gated');
  });

  it('preserves holdIsolationForHuman when provided', () => {
    expect(validatePatch({ autoIRProfile: { enabled: true, holdIsolationForHuman: false } }).autoIRProfile.holdIsolationForHuman).toBe(false);
  });

  it('preserves and clamps snapshotOnsetMarginMinutes', () => {
    expect(validatePatch({ autoIRProfile: { enabled: true, snapshotOnsetMarginMinutes: 15 } }).autoIRProfile.snapshotOnsetMarginMinutes).toBe(15);
    // Non-numeric / negative → safe default 10.
    expect(validatePatch({ autoIRProfile: { enabled: true, snapshotOnsetMarginMinutes: -5 } }).autoIRProfile.snapshotOnsetMarginMinutes).toBe(10);
  });

  it('preserves the full autonomy profile together', () => {
    const result = validatePatch({ autoIRProfile: {
      enabled: true, autoRestore: true, restoreAutonomy: 'gated', holdIsolationForHuman: true, snapshotOnsetMarginMinutes: 10,
    } });
    expect(result.autoIRProfile).toEqual({
      enabled: true, killEncryptor: true, autoRestore: true, restoreAutonomy: 'gated', holdIsolationForHuman: true, snapshotOnsetMarginMinutes: 10,
    });
  });

  it('omits restore-autonomy fields when not provided (minimal profile unchanged)', () => {
    const result = validatePatch({ autoIRProfile: { enabled: true } });
    expect(result.autoIRProfile).toEqual({ enabled: true, killEncryptor: true });
  });
});

describe('db.updateClient — autoIRProfile whitelist', () => {
  it('persists autoIRProfile through the PATCH write path', () => {
    const profile = { enabled: true, killEncryptor: true };
    const updated = db.updateClient('dev-1', { autoIRProfile: profile });
    expect(updated.autoIRProfile).toEqual(profile);
    // Re-read from store to confirm it was actually written.
    expect(db.getClient('dev-1').autoIRProfile).toEqual(profile);
  });

  it('persists null (clear) through the PATCH write path', () => {
    db.updateClient('dev-1', { autoIRProfile: { enabled: true, killEncryptor: true } });
    db.updateClient('dev-1', { autoIRProfile: null });
    expect(db.getClient('dev-1').autoIRProfile).toBeNull();
  });
});

describe('buildAgentConfig — autoIRProfile distribution', () => {
  it('returns autoIRProfile as null when not set', () => {
    const cfg = buildAgentConfig('dev-1');
    expect(cfg.autoIRProfile).toBeNull();
  });

  it('returns autoIRProfile object when set on the client', () => {
    const profile = { enabled: true, killEncryptor: false };
    db.upsertClient({ id: 'dev-1', name: 'D1', status: 'online', autoIRProfile: profile });
    const cfg = buildAgentConfig('dev-1');
    expect(cfg.autoIRProfile).toEqual(profile);
  });
});

// ── F9: partial PATCH must not silently drop the restore-autonomy fields ────
// F2 fixed the sanitizer dropping these fields outright. F9 is its residual:
// validatePatch still rebuilds the profile from scratch, so a later partial
// PATCH like {autoIRProfile:{enabled:true}} re-creates the exact dead-restore
// state F2 fixed — no error, no symptom, until a real incident fails to
// restore. Sticky-by-default is the safe direction for these four.
describe('validatePatch — autoIRProfile restore-autonomy stickiness (F9)', () => {
  const FULL = {
    enabled: true,
    killEncryptor: true,
    autoRestore: true,
    restoreAutonomy: 'gated',
    holdIsolationForHuman: true,
    snapshotOnsetMarginMinutes: 0,
  };

  it('preserves the four restore-autonomy fields when the PATCH omits them', () => {
    const result = validatePatch({ autoIRProfile: { enabled: true } }, FULL);
    expect(result.error).toBeUndefined();
    expect(result.autoIRProfile.autoRestore).toBe(true);
    expect(result.autoIRProfile.restoreAutonomy).toBe('gated');
    expect(result.autoIRProfile.holdIsolationForHuman).toBe(true);
    expect(result.autoIRProfile.snapshotOnsetMarginMinutes).toBe(0);
  });

  it('lets an explicit value in the body override the stored one', () => {
    const result = validatePatch({ autoIRProfile: { enabled: true, autoRestore: false } }, FULL);
    expect(result.autoIRProfile.autoRestore).toBe(false);
    expect(result.autoIRProfile.restoreAutonomy).toBe('gated'); // untouched key still inherited
  });

  it('still applies the established enabled/killEncryptor semantics', () => {
    // These two are explicit-per-request toggles, NOT sticky — omitting
    // killEncryptor defaults it to true even when stored false.
    const result = validatePatch({ autoIRProfile: { enabled: false } },
      { ...FULL, killEncryptor: false });
    expect(result.autoIRProfile.enabled).toBe(false);
    expect(result.autoIRProfile.killEncryptor).toBe(true);
  });

  it('an explicit null still clears everything (stickiness must not resurrect)', () => {
    const result = validatePatch({ autoIRProfile: null }, FULL);
    expect(result.autoIRProfile).toBeNull();
  });

  it('behaves exactly as before when no existing profile is supplied', () => {
    const result = validatePatch({ autoIRProfile: { enabled: true } });
    expect(result.autoIRProfile).toEqual({ enabled: true, killEncryptor: true });
  });

  it('ignores a non-object existing profile instead of throwing', () => {
    for (const bogus of [null, undefined, 'nope', 42, ['a']]) {
      const result = validatePatch({ autoIRProfile: { enabled: true } }, bogus);
      expect(result.autoIRProfile).toEqual({ enabled: true, killEncryptor: true });
    }
  });

  it('END-TO-END: enabling auto-IR later does not disable autoRestore', () => {
    // The real F9 scenario, through the DB write path.
    db.updateClient('dev-1', { autoIRProfile: validatePatch({ autoIRProfile: FULL }).autoIRProfile });
    expect(db.getClient('dev-1').autoIRProfile.autoRestore).toBe(true);

    const stored = db.getClient('dev-1').autoIRProfile;
    const next = validatePatch({ autoIRProfile: { enabled: true } }, stored);
    db.updateClient('dev-1', { autoIRProfile: next.autoIRProfile });

    expect(db.getClient('dev-1').autoIRProfile.autoRestore).toBe(true);
    expect(db.getClient('dev-1').autoIRProfile.restoreAutonomy).toBe('gated');
  });
});
