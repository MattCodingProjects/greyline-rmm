import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-decomm-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-decomm';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

describe('tombstones', () => {
  it('addTombstone returns a record with id + decommissionedAt and persists', () => {
    const rec = db.addTombstone({
      kind: 'device', clientId: 'c-old-pc', companyId: 'co-1',
      displayName: 'Old PC', decommissionedBy: 'admin@greyline', warnings: ['w1'],
    });
    expect(rec.id).toBeTruthy();
    expect(rec.decommissionedAt).toBeGreaterThan(0);
    expect(db.listTombstones()).toHaveLength(1);
  });

  it('getTombstoneForClient matches device tombstones only', () => {
    db.addTombstone({ kind: 'device', clientId: 'c-x', displayName: 'X', decommissionedBy: 'a' });
    db.addTombstone({ kind: 'company', companyId: 'co-9', companyName: 'Acme', displayName: 'Acme', decommissionedBy: 'a' });
    expect(db.getTombstoneForClient('c-x')).toBeTruthy();
    expect(db.getTombstoneForClient('co-9')).toBeNull();
    expect(db.getTombstoneForClient('c-other')).toBeNull();
  });

  it('getTombstoneForCompanyName matches case-insensitively with trim', () => {
    db.addTombstone({ kind: 'company', companyId: 'co-9', companyName: 'Acme Bank', displayName: 'Acme Bank', decommissionedBy: 'a' });
    expect(db.getTombstoneForCompanyName('  acme bank ')).toBeTruthy();
    expect(db.getTombstoneForCompanyName('Other')).toBeNull();
  });

  it('getTombstoneForCompanyId matches company tombstones only', () => {
    db.addTombstone({ kind: 'company', companyId: 'co-9', companyName: 'Acme', displayName: 'Acme', decommissionedBy: 'a' });
    expect(db.getTombstoneForCompanyId('co-9')).toBeTruthy();
    expect(db.getTombstoneForCompanyId('co-nope')).toBeNull();
  });

  it('removeTombstone deletes; updateTombstoneWarnings replaces warnings', () => {
    const rec = db.addTombstone({ kind: 'device', clientId: 'c-x', displayName: 'X', decommissionedBy: 'a', warnings: ['old'] });
    expect(db.updateTombstoneWarnings(rec.id, ['new'])).toBe(true);
    expect(db.listTombstones()[0].warnings).toEqual(['new']);
    expect(db.removeTombstone(rec.id)).toBe(true);
    expect(db.listTombstones()).toHaveLength(0);
    expect(db.removeTombstone('nope')).toBe(false);
  });

  it('tombstones survive a reload from disk', () => {
    db.addTombstone({ kind: 'device', clientId: 'c-x', displayName: 'X', decommissionedBy: 'a' });
    delete require.cache[require.resolve('../db.js')];
    const db2 = require('../db.js');
    expect(db2.getTombstoneForClient('c-x')).toBeTruthy();
  });
});

describe('purgeClientData', () => {
  it('removes the client action rows and installed-apps snapshot, leaves others', () => {
    db.insertAction({ id: 'a1', clientId: 'c-x', type: 'disk_usage', payload: {}, dispatchedAt: 1, dispatchedBy: 't', status: 'pending' });
    db.insertAction({ id: 'a2', clientId: 'c-keep', type: 'disk_usage', payload: {}, dispatchedAt: 1, dispatchedBy: 't', status: 'pending' });
    db.setInstalledApps('c-x', [{ name: 'App' }], Date.now());
    db.setInstalledApps('c-keep', [{ name: 'App' }], Date.now());
    const counts = db.purgeClientData('c-x');
    expect(counts).toEqual({ actions: 1, installedApps: 1 });
    expect(db.getActionById('a1')).toBeNull();
    expect(db.getActionById('a2')).toBeTruthy();
    expect(db.getInstalledApps('c-x')).toBeFalsy();
    expect(db.getInstalledApps('c-keep')).toBeTruthy();
  });
});
