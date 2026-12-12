// Fix Task 6 (perf plan): high-frequency non-audit writers (alerts, actions,
// client upserts, installed-apps, backup results, token-touch) route through
// the debounced scheduleSave() instead of a synchronous save() per call.
// Audit chain + kill-switch durability are load-bearing and MUST stay
// synchronous — this file asserts both halves of that boundary.
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
let dbFile;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-debounced-writers-'));
  dbFile = path.join(tmp, 'greyline.json');
  process.env.DB_FILE = dbFile;
  process.env.DB_KEY = 'test-db-key-debounced-writers';
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

function reload() {
  delete require.cache[require.resolve('../db.js')];
  return require('../db.js');
}

describe('high-frequency writers are debounced (scheduleSave, not save)', () => {
  it('insertAlert does not write the file synchronously, but is persisted after flush()', () => {
    db.createCompany({ name: 'seed' }); // establishes the file synchronously
    const before = fs.readFileSync(dbFile);

    const alert = db.insertAlert({ client_id: 'cl-1', severity: 'WARNING', type: 'Test', detail: 'x', timestamp: 1000 });
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);

    db.flush();
    const db2 = reload();
    expect(db2.getAlertById(alert.id)).toMatchObject({ client_id: 'cl-1', type: 'Test' });
  });

  it('insertAction does not write the file synchronously, but is persisted after flush()', () => {
    db.createCompany({ name: 'seed' });
    const before = fs.readFileSync(dbFile);

    db.insertAction({ id: 'act-1', clientId: 'cl-1', type: 'reboot', payload: {}, dispatchedAt: Date.now(), status: 'sent' });
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);

    db.flush();
    const db2 = reload();
    expect(db2.getActionById('act-1')).toMatchObject({ clientId: 'cl-1', type: 'reboot' });
  });

  it('upsertClient does not write the file synchronously, but is persisted after flush()', () => {
    db.createCompany({ name: 'seed' });
    const before = fs.readFileSync(dbFile);

    db.upsertClient({ id: 'cl-2', name: 'Device Two' });
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);

    db.flush();
    const db2 = reload();
    expect(db2.getClient('cl-2')?.name).toBe('Device Two');
  });

  it('resolveAlert and deleteAlert debounce their save', () => {
    const a1 = db.insertAlert({ client_id: 'cl-4', severity: 'INFO', type: 'A', detail: '', timestamp: 1 });
    const a2 = db.insertAlert({ client_id: 'cl-4', severity: 'INFO', type: 'B', detail: '', timestamp: 2 });
    db.flush();
    const before = fs.readFileSync(dbFile);

    db.resolveAlert(a1.id);
    db.deleteAlert(a2.id);
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);

    db.flush();
    const db2 = reload();
    expect(db2.getAlertById(a1.id)?.resolved).toBe(true);
    expect(db2.getAlertById(a2.id)).toBeNull();
  });

  it('updateActionResult and deleteActions debounce their save', () => {
    db.insertAction({ id: 'act-2', clientId: 'cl-5', type: 'reboot', payload: {}, dispatchedAt: Date.now(), status: 'sent' });
    db.insertAction({ id: 'act-3', clientId: 'cl-5', type: 'reboot', payload: {}, dispatchedAt: Date.now(), status: 'sent' });
    db.flush();
    const before = fs.readFileSync(dbFile);

    db.updateActionResult('act-2', { status: 'success', stdout: 'ok' });
    db.deleteActions(['act-3']);
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);

    db.flush();
    const db2 = reload();
    expect(db2.getActionById('act-2')?.status).toBe('success');
    expect(db2.getActionById('act-3')).toBeNull();
  });

  it('setInstalledApps and recordBackupResult debounce their save', () => {
    db.upsertClient({ id: 'cl-6', name: 'Six' });
    db.flush();
    const before = fs.readFileSync(dbFile);

    db.setInstalledApps('cl-6', [{ name: 'App1', version: '1.0' }], Date.now());
    db.recordBackupResult('cl-6', { status: 'ok' });
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);

    db.flush();
    const db2 = reload();
    expect(db2.getInstalledApps('cl-6')?.apps).toHaveLength(1);
    expect(db2.getBackupState('cl-6')?.lastStatus).toBe('ok');
  });

  it('touchAgentToken and touchOrchestratorToken debounce their save', () => {
    const rec = db.createAgentToken({ clientId: 'cl-3', tokenHash: 'hash-1' });
    const orec = db.createOrchestratorToken({ companyId: 'co-1', tokenHash: 'hash-2' });
    db.flush();
    const before = fs.readFileSync(dbFile);

    db.touchAgentToken(rec.id);
    db.touchOrchestratorToken(orec.id);
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);

    db.flush();
    const db2 = reload();
    expect(db2.getAgentTokenByHash('hash-1').lastSeenAt).toBeGreaterThan(0);
    expect(db2.getOrchestratorTokenByHash('hash-2').lastSeenAt).toBeGreaterThan(0);
  });
});

describe('audit chain + kill-switch durability stays synchronous (guardrail)', () => {
  it('appendAuditEvent persists immediately — a fresh reload with NO flush() sees it', () => {
    db.appendAuditEvent('test_event', 'tester', { x: 1 });

    const db2 = reload(); // no flush() — proves the write already hit disk
    const chain = db2.getAuditChain();
    expect(chain.some(e => e.type === 'test_event')).toBe(true);
  });

  it('setDispatchHalt persists immediately — a fresh reload with NO flush() sees it', () => {
    db.setDispatchHalt('fleet', null, true, { by: 'tester', reason: 'incident' });

    const db2 = reload(); // no flush()
    expect(db2.getDispatchHalt().fleet.halted).toBe(true);
  });
});
