// alertPolicyDb.test.js — db-layer helpers for the per-type alert policy.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db;
const DEV = 'c-policy-db';

beforeAll(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-policydb-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-policydb';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  db.upsertClient({ id: DEV, name: 'Policy DB', status: 'online' });
});

describe('findOpenDeviceAlertByDetail', () => {
  it('matches only the exact (client, type, detail) among open non-PSR rows', () => {
    const a = db.insertAlert({ client_id: DEV, type: 'Unexpected Shutdown', severity: 'WARNING', detail: 'at 10:00', timestamp: 1000 });
    expect(db.findOpenDeviceAlertByDetail(DEV, 'Unexpected Shutdown', 'at 10:00')?.id).toBe(a.id);
    expect(db.findOpenDeviceAlertByDetail(DEV, 'Unexpected Shutdown', 'at 11:00')).toBeNull();
    expect(db.findOpenDeviceAlertByDetail(DEV, 'Unexpected Shutdown', null)).toBeNull();
    db.resolveAlert(a.id);
    expect(db.findOpenDeviceAlertByDetail(DEV, 'Unexpected Shutdown', 'at 10:00')).toBeNull();
  });

  it('never matches PSR-category rows', () => {
    db.insertAlert({ client_id: DEV, category: 'server', kind: 'svc_down', type: 'Unexpected Shutdown', detail: 'x', timestamp: 1000 });
    expect(db.findOpenDeviceAlertByDetail(DEV, 'Unexpected Shutdown', 'x')).toBeNull();
  });
});

describe('countRecentDeviceAlerts', () => {
  it('counts open AND resolved rows of the (client, type) inside the window', () => {
    const t0 = 50_000;
    const r1 = db.insertAlert({ client_id: DEV, type: 'CapType', severity: 'WARNING', detail: 'a', timestamp: t0 });
    db.resolveAlert(r1.id);
    db.insertAlert({ client_id: DEV, type: 'CapType', severity: 'WARNING', detail: 'b', timestamp: t0 + 10 });
    db.insertAlert({ client_id: DEV, type: 'CapType', severity: 'WARNING', detail: 'old', timestamp: t0 - 10 });
    expect(db.countRecentDeviceAlerts(DEV, 'CapType', t0)).toBe(2);
    expect(db.countRecentDeviceAlerts(DEV, 'OtherType', 0)).toBe(0);
  });
});

describe('getDueReminderAlerts / touchAlertNotified', () => {
  it('returns open remind-class alerts past the cadence; touch restamps', () => {
    const now = 200_000_000;
    const due = db.insertAlert({ client_id: DEV, type: 'Firewall Disabled', severity: 'CRITICAL', detail: 'off', timestamp: now - 90_000_000, last_notified_at: now - 90_000_000 });
    db.insertAlert({ client_id: DEV, type: 'Antivirus Not Active', severity: 'CRITICAL', detail: 'none', timestamp: now - 1000, last_notified_at: now - 1000 }); // not due
    db.insertAlert({ client_id: DEV, type: 'Disk Almost Full', severity: 'WARNING', detail: '91%', timestamp: now - 90_000_000 }); // wrong class
    const resolved = db.insertAlert({ client_id: DEV, type: 'Gatekeeper Disabled', severity: 'CRITICAL', detail: 'off', timestamp: now - 90_000_000 });
    db.resolveAlert(resolved.id);

    const dueList = db.getDueReminderAlerts(now, 86_400_000);
    expect(dueList.map((a) => a.id)).toEqual([due.id]);

    db.touchAlertNotified(due.id, now);
    expect(db.getDueReminderAlerts(now, 86_400_000)).toEqual([]);
    expect(db.getAlertById(due.id).last_notified_at).toBe(now);
  });

  it('legacy rows without last_notified_at fall back to timestamp', () => {
    const now = 400_000_000;
    const legacy = db.insertAlert({ client_id: DEV, type: 'XProtect Not Found', severity: 'CRITICAL', detail: 'missing', timestamp: now - 90_000_000 });
    expect(db.getDueReminderAlerts(now, 86_400_000).map((a) => a.id)).toContain(legacy.id);
    db.resolveAlert(legacy.id);
  });
});
