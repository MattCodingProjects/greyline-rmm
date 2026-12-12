// alertDedup.test.js
//
// End-user-device (non-PSR) threat_alerts must fire ONCE per issue: while an
// unresolved alert with the same (client_id, type) is open, re-fires of the
// same condition are dropped entirely (no new row, no email, no fixit
// webhook). Resolving the alert re-arms it — only then may the same condition
// produce a new alert. Different types / different devices are independent.
//
// Regression: a single persistent issue on one device emailed the operator
// 15+ times because every agent re-fire inserted a fresh row + notification.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

const AGENT_KEY = 'test-agent-key-dedup';
const DEVICE_A = 'c-dedup-a';
const DEVICE_B = 'c-dedup-b';

let serverMod, db, ioClient, port;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-dedup-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-dedup';
  process.env.AGENT_KEY = AGENT_KEY;
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  db.upsertClient({ id: DEVICE_A, name: 'Dedup A', status: 'online' });
  db.upsertClient({ id: DEVICE_B, name: 'Dedup B', status: 'online' });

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

function connectAgent(clientId) {
  const token = issueAgentToken(db, clientId);
  return new Promise((resolve, reject) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'agent', clientId },
      auth: { token },
      reconnection: false,
      timeout: 2000,
    });
    s.on('connect', () => resolve(s));
    s.on('connect_error', (e) => reject(new Error(e.message)));
  });
}

const alertsFor = (clientId, type) =>
  db.getAlerts(200).filter((a) => a.client_id === clientId && a.type === type);

describe('end-user threat_alert dedup (once until resolved)', () => {
  it('drops re-fires of the same open (client, type); resolve re-arms it', async () => {
    const s = await connectAgent(DEVICE_A);

    const fire = () => s.emit('threat_alert', {
      type: 'Disk Almost Full', severity: 'WARNING', detail: 'Disk at 91%',
    });

    // First fire → exactly one row.
    fire();
    await sleep(200);
    expect(alertsFor(DEVICE_A, 'Disk Almost Full').length).toBe(1);

    // Storm of re-fires while still open → still exactly one row.
    fire(); fire(); fire();
    await sleep(300);
    expect(alertsFor(DEVICE_A, 'Disk Almost Full').length).toBe(1);

    // Technician resolves → the SAME condition may fire again, once.
    const open = alertsFor(DEVICE_A, 'Disk Almost Full')[0];
    db.resolveAlert(open.id);
    fire(); fire();
    await sleep(300);
    const after = alertsFor(DEVICE_A, 'Disk Almost Full');
    expect(after.length).toBe(2);
    expect(after.filter((a) => !a.resolved).length).toBe(1);

    s.disconnect();
  });

  it('does not suppress a different type on the same device, or the same type on another device', async () => {
    const sA = await connectAgent(DEVICE_A);
    const sB = await connectAgent(DEVICE_B);

    sA.emit('threat_alert', { type: 'Firewall Disabled', severity: 'CRITICAL', detail: 'off' });
    sB.emit('threat_alert', { type: 'Disk Almost Full', severity: 'WARNING', detail: 'Disk at 95%' });
    await sleep(300);

    expect(alertsFor(DEVICE_A, 'Firewall Disabled').length).toBe(1);
    expect(alertsFor(DEVICE_B, 'Disk Almost Full').length).toBe(1);

    sA.disconnect();
    sB.disconnect();
  });
});

describe('event-class types (Unexpected Shutdown): every distinct occurrence', () => {
  it('new detail inserts while an older alert is open; identical detail is dropped', async () => {
    const s = await connectAgent(DEVICE_B);
    const fire = (detail) => s.emit('threat_alert', {
      type: 'Unexpected Shutdown', severity: 'WARNING', detail,
    });

    fire('Unexpected shutdown at 2026-07-12 10:00 - Kernel-Power 41');
    await sleep(200);
    expect(alertsFor(DEVICE_B, 'Unexpected Shutdown').length).toBe(1);

    // identical re-fire (agent restart replay) → dropped
    fire('Unexpected shutdown at 2026-07-12 10:00 - Kernel-Power 41');
    await sleep(200);
    expect(alertsFor(DEVICE_B, 'Unexpected Shutdown').length).toBe(1);

    // NEW shutdown while the first is still open → inserts
    fire('Unexpected shutdown at 2026-07-12 11:30 - Kernel-Power 41');
    await sleep(200);
    const rows = alertsFor(DEVICE_B, 'Unexpected Shutdown');
    expect(rows.length).toBe(2);
    expect(rows.every((a) => a.last_notified_at != null)).toBe(true);

    s.disconnect();
  });

  it('caps event inserts per (client, type) per 24h at ALERT_EVENT_MAX_PER_DAY', async () => {
    const s = await connectAgent(DEVICE_B);
    // 2 rows already exist from the previous test; cap default is 10 → 8 more fit.
    for (let i = 0; i < 12; i++) {
      s.emit('threat_alert', {
        type: 'Unexpected Shutdown', severity: 'WARNING',
        detail: `Unexpected shutdown at 2026-07-12 12:${String(i).padStart(2, '0')} - Kernel-Power 41`,
      });
    }
    await sleep(500);
    expect(alertsFor(DEVICE_B, 'Unexpected Shutdown').length).toBe(10);
    s.disconnect();
  });

  it('remind/once classes keep the (client, type) gate regardless of detail', async () => {
    const s = await connectAgent(DEVICE_B);
    s.emit('threat_alert', { type: 'Firewall Disabled', severity: 'CRITICAL', detail: 'Domain profile OFF' });
    await sleep(200);
    s.emit('threat_alert', { type: 'Firewall Disabled', severity: 'CRITICAL', detail: 'Public profile OFF' });
    await sleep(200);
    expect(alertsFor(DEVICE_B, 'Firewall Disabled').length).toBe(1);
    s.disconnect();
  });
});
