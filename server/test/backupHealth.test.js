import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

// SP-1 Task 3 — backup_result socket handling + stale/failed backup health signals.

const AGENT_KEY = 'test-agent-key-backuphealth';

let serverMod;
let db;
let ioClient;
let port;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-backuphealth-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-backuphealth';
  process.env.AGENT_KEY = AGENT_KEY;
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('correct-horse-admin1'), role: 'admin' });

  delete require.cache[require.resolve('../index.js')];
  serverMod = require('../index.js');
  ioClient = require('socket.io-client');

  await new Promise((resolve) => {
    serverMod.server.listen(0, '127.0.0.1', () => {
      port = serverMod.server.address().port;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise((r) => serverMod.server.close(r));
});

beforeEach(() => {
  db._resetForTests();
  db.upsertClient({ id: 'cl-1', name: 'dev-1', status: 'online' });
});

function connectAgent(clientId) {
  const token = issueAgentToken(db, clientId);
  return new Promise((resolve, reject) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'agent', clientId },
      auth: { token },
      reconnection: false,
      timeout: 1500,
    });
    s.on('connect', () => resolve(s));
    s.on('connect_error', (e) => reject(new Error(e.message)));
  });
}

function disconnectAndWait(s) {
  return new Promise((resolve) => {
    s.on('disconnect', () => resolve());
    s.disconnect();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── backup health signals ───────────────────────────────────────────────────

describe('backup health signals', () => {
  it('records a successful backup and fires no alert', async () => {
    const s = await connectAgent('cl-1');
    s.emit('backup_result', { status: 'ok', kind: 'backup', snapshotId: 'abc123', bytes: 1024 });
    await sleep(150);
    expect(db.getBackupState('cl-1').lastStatus).toBe('ok');
    expect(db.getBackupState('cl-1').lastBackupAt).toBeTypeOf('number');
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).toBeNull();
    await disconnectAndWait(s);
  });

  it('opens a backup_failed server alert on a failed result', async () => {
    const s = await connectAgent('cl-1');
    s.emit('backup_result', { status: 'failed', kind: 'backup', error: 'restic exited 1' });
    await sleep(150);
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).not.toBeNull();
    await disconnectAndWait(s);
  });

  it('opens backup_integrity_failed on an integrity_failed result', async () => {
    const s = await connectAgent('cl-1');
    s.emit('backup_result', { status: 'integrity_failed', kind: 'check', error: 'repo corrupt' });
    await sleep(150);
    expect(db.findOpenServerAlert('cl-1', 'backup_integrity_failed', null)).not.toBeNull();
    await disconnectAndWait(s);
  });

  it('reaper opens backup_stale when last success is too old', async () => {
    db.upsertClient({ id: 'cl-1', name: 'dev-1', status: 'online', backupProfile: { enabled: true, level: 'data', paths: ['C:/x'], schedule: 'daily', retention: { daily: 30, weekly: 12, monthly: 12 }, repoId: 'cl-1' } });
    db.recordBackupResult('cl-1', { status: 'ok', kind: 'backup' });
    db.getBackupState('cl-1').lastBackupAt = 1; // 1970 — force staleness
    serverMod.reapStaleBackups(() => Date.now());
    expect(db.findOpenServerAlert('cl-1', 'backup_stale', null)).not.toBeNull();
  });

  it('reaper ignores devices without backup enabled', async () => {
    db.upsertClient({ id: 'cl-2', name: 'dev-2', status: 'online' });
    serverMod.reapStaleBackups(() => Date.now());
    expect(db.findOpenServerAlert('cl-2', 'backup_stale', null)).toBeNull();
  });

  it('resolves an open backup_failed alert on the next successful backup', async () => {
    const s = await connectAgent('cl-1');
    s.emit('backup_result', { status: 'failed', kind: 'backup', error: 'x' });
    await sleep(150);
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).not.toBeNull();
    s.emit('backup_result', { status: 'ok', kind: 'backup', snapshotId: 'a1' });
    await sleep(150);
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).toBeNull();
    await disconnectAndWait(s);
  });

  it('does not double-insert on a repeated failed result (dedup)', async () => {
    const s = await connectAgent('cl-1');
    s.emit('backup_result', { status: 'failed', kind: 'backup', error: 'x' });
    await sleep(150);
    s.emit('backup_result', { status: 'failed', kind: 'backup', error: 'x again' });
    await sleep(150);
    // Exactly one open alert should exist; resolving it once leaves none.
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).not.toBeNull();
    const firstResolved = db.resolveServerAlert('cl-1', 'backup_failed', null);
    expect(firstResolved).not.toBeNull();
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).toBeNull();
    await disconnectAndWait(s);
  });

  it('keeps lastBackupAt unchanged on a failed result', async () => {
    db.recordBackupResult('cl-1', { status: 'ok', kind: 'backup' });
    const goodAt = db.getBackupState('cl-1').lastBackupAt;
    db.recordBackupResult('cl-1', { status: 'failed', kind: 'backup', error: 'x' });
    expect(db.getBackupState('cl-1').lastBackupAt).toBe(goodAt);
    expect(db.getBackupState('cl-1').lastStatus).toBe('failed');
  });

  it('backup alerts survive the 75-min staleness sweep (not phantom-resolved)', async () => {
    const s = await connectAgent('cl-1');
    s.emit('backup_result', { status: 'failed', kind: 'backup', error: 'x' });
    await sleep(150);
    const alert = db.findOpenServerAlert('cl-1', 'backup_failed', null);
    expect(alert).not.toBeNull();
    // Age it far past the staleness window, then run the reaper — must not touch it.
    alert.last_firing_at = 1; // 1970
    serverMod.reapStaleServerAlerts(() => Date.now());
    expect(db.findOpenServerAlert('cl-1', 'backup_failed', null)).not.toBeNull();
    await disconnectAndWait(s);
  });
});
