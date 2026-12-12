import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// SP2 signal bridge — staleness reaper: auto-resolve server alerts that stopped
// re-firing (lost-resolved-signal safety net) and forward synthetic resolved
// webhooks to PSR. db helpers are pure unit-tested; the index.js wiring is
// asserted via a global.fetch stub partitioned by the PSR ingest URL (the
// webhook modules load through node's CommonJS require, which bypasses vi.mock).

let serverMod, db;

const PSR_BASE = 'http://psr.test';
const PSR_INGEST = `${PSR_BASE}/alerts/ingest/greyline`;

let captured = [];
const psrCalls = () => captured.filter((c) => c.url === PSR_INGEST);

beforeAll(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-reaper-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-reaper';
  process.env.AGENT_KEY = 'legacy-agent-key';
  process.env.PSR_BASE_URL = PSR_BASE;
  process.env.PSR_API_KEY = 'psr-test-key';
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../index.js')];
  delete require.cache[require.resolve('../psrWebhook.js')];
  serverMod = require('../index.js');
  db = require('../db.js');
});

beforeEach(() => {
  db._resetForTests();
  captured = [];
  global.fetch = vi.fn(async (url, init) => {
    captured.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    return new Response('ok', { status: 200 });
  });
});

const MAX = 60_000;

describe('db.sweepStaleServerAlerts', () => {
  it('resolves and returns an open server alert past maxAge (by last_firing_at)', () => {
    const now = 1_000_000;
    const a = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down', service: 'Spooler',
      severity: 'CRITICAL', timestamp: now - 999_999, last_firing_at: now - (MAX + 1),
    });
    const stale = db.sweepStaleServerAlerts(now, MAX);
    expect(stale.map(s => s.id)).toContain(a.id);
    expect(db.getAlertById(a.id).resolved).toBe(true);
    expect(db.getAlertById(a.id).resolved_at).toBe(now);
  });

  it('does NOT resolve an alert still within maxAge', () => {
    const now = 1_000_000;
    const a = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down', service: 'Spooler',
      severity: 'CRITICAL', timestamp: now, last_firing_at: now - (MAX - 1),
    });
    const stale = db.sweepStaleServerAlerts(now, MAX);
    expect(stale.map(s => s.id)).not.toContain(a.id);
    expect(db.getAlertById(a.id).resolved).toBe(false);
  });

  it('never sweeps a non-server open alert', () => {
    const now = 1_000_000;
    const a = db.insertAlert({
      client_id: 'cl-1', type: 'high_cpu', severity: 'high',
      timestamp: now - 10_000_000, last_firing_at: now - 10_000_000,
    });
    const stale = db.sweepStaleServerAlerts(now, MAX);
    expect(stale.map(s => s.id)).not.toContain(a.id);
    expect(db.getAlertById(a.id).resolved).toBe(false);
  });

  it('skips already-resolved server alerts', () => {
    const now = 1_000_000;
    const a = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down', service: 'Spooler',
      severity: 'CRITICAL', timestamp: now - 10_000_000, last_firing_at: now - 10_000_000,
    });
    db.resolveAlert(a.id);
    const before = db.getAlertById(a.id).resolved_at;
    const stale = db.sweepStaleServerAlerts(now, MAX);
    expect(stale.map(s => s.id)).not.toContain(a.id);
    // resolved_at not overwritten
    expect(db.getAlertById(a.id).resolved_at).toBe(before);
  });

  it('falls back to timestamp when last_firing_at is absent', () => {
    const now = 1_000_000;
    const a = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'reboot_pending',
      severity: 'WARNING', timestamp: now - (MAX + 1),
    });
    expect(a.last_firing_at).toBeUndefined();
    const stale = db.sweepStaleServerAlerts(now, MAX);
    expect(stale.map(s => s.id)).toContain(a.id);
    expect(db.getAlertById(a.id).resolved).toBe(true);
  });

  it('does NOT resolve a stale alert whose client is offline (asleep laptop cannot refire)', () => {
    const now = 1_000_000;
    db.upsertClient({ id: 'cl-asleep', name: 'MacBook', status: 'offline' });
    const a = db.insertAlert({
      client_id: 'cl-asleep', category: 'server', kind: 'updates_stale',
      severity: 'WARNING', timestamp: now - 10_000_000, last_firing_at: now - 10_000_000,
    });
    const stale = db.sweepStaleServerAlerts(now, MAX);
    expect(stale.map(s => s.id)).not.toContain(a.id);
    expect(db.getAlertById(a.id).resolved).toBe(false);
  });

  it('still resolves a stale alert whose client is online (agent stopped refiring while connected)', () => {
    const now = 1_000_000;
    db.upsertClient({ id: 'cl-awake', name: 'SrvBox', status: 'online' });
    const a = db.insertAlert({
      client_id: 'cl-awake', category: 'server', kind: 'service_down', service: 'Spooler',
      severity: 'CRITICAL', timestamp: now - 10_000_000, last_firing_at: now - 10_000_000,
    });
    const stale = db.sweepStaleServerAlerts(now, MAX);
    expect(stale.map(s => s.id)).toContain(a.id);
    expect(db.getAlertById(a.id).resolved).toBe(true);
  });
});

describe('db.touchServerAlertsForClient', () => {
  it('restamps last_firing_at on every open server alert of that client only', () => {
    const open = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'updates_stale',
      severity: 'WARNING', timestamp: 1000, last_firing_at: 1000,
    });
    const openOther = db.insertAlert({
      client_id: 'cl-2', category: 'server', kind: 'updates_stale',
      severity: 'WARNING', timestamp: 1000, last_firing_at: 1000,
    });
    const resolved = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down', service: 'Spooler',
      severity: 'CRITICAL', timestamp: 1000, last_firing_at: 1000,
    });
    db.resolveAlert(resolved.id);
    const nonServer = db.insertAlert({
      client_id: 'cl-1', type: 'high_cpu', severity: 'high', timestamp: 1000,
    });

    const touched = db.touchServerAlertsForClient('cl-1', 9000);
    expect(touched.map(a => a.id)).toEqual([open.id]);
    expect(db.getAlertById(open.id).last_firing_at).toBe(9000);
    expect(db.getAlertById(openOther.id).last_firing_at).toBe(1000);
    expect(db.getAlertById(resolved.id).last_firing_at).toBe(1000);
    expect(db.getAlertById(nonServer.id).last_firing_at).toBeUndefined();
  });

  it('returns [] and does not save when the client has no open server alerts', () => {
    expect(db.touchServerAlertsForClient('cl-none', 9000)).toEqual([]);
  });
});

describe('db.touchServerAlert', () => {
  it('updates last_firing_at and returns the alert', () => {
    const a = db.insertAlert({
      client_id: 'cl-1', category: 'server', kind: 'service_down', service: 'Spooler',
      severity: 'CRITICAL', timestamp: 1000, last_firing_at: 1000,
    });
    const updated = db.touchServerAlert(a.id, 5000);
    expect(updated.id).toBe(a.id);
    expect(updated.last_firing_at).toBe(5000);
    expect(db.getAlertById(a.id).last_firing_at).toBe(5000);
  });

  it('returns null for an unknown id', () => {
    expect(db.touchServerAlert(99999, 5000)).toBeNull();
  });
});

describe('reapStaleServerAlerts (index.js wiring)', () => {
  it('resolves stale alert AND forwards a resolved webhook to PSR with title/service', async () => {
    const now = 2_000_000;
    db.upsertClient({ id: 'cl-reaper', name: 'srvbox', status: 'online' });
    const a = db.insertAlert({
      client_id: 'cl-reaper', category: 'server', kind: 'service_down', service: 'Spooler',
      title: 'Spooler down', severity: 'CRITICAL', timestamp: now - 10_000_000,
      last_firing_at: now - 10_000_000,
    });

    const stale = serverMod.reapStaleServerAlerts(() => now);
    expect(stale.map(s => s.id)).toContain(a.id);
    expect(db.getAlertById(a.id).resolved).toBe(true);

    // fireServerSignalWebhook is async fire-and-forget; let the microtask + fetch land.
    await new Promise((r) => setTimeout(r, 50));
    expect(psrCalls().length).toBe(1);
    const body = psrCalls()[0].body;
    expect(body.status).toBe('resolved');
    expect(body.title).toBe('Spooler down');
    expect(body.service).toBe('Spooler');
    expect(body.clientId).toBe('cl-reaper');
  });

  it('no-op when nothing is stale (no webhook fired)', async () => {
    const now = 2_000_000;
    db.insertAlert({
      client_id: 'cl-fresh', category: 'server', kind: 'service_down', service: 'Spooler',
      title: 'fresh', severity: 'CRITICAL', timestamp: now, last_firing_at: now,
    });
    const stale = serverMod.reapStaleServerAlerts(() => now);
    expect(stale.length).toBe(0);
    await new Promise((r) => setTimeout(r, 50));
    expect(psrCalls().length).toBe(0);
  });
});
