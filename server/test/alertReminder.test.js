// alertReminder.test.js — daily reminder sweep for open remind-class alerts.
// Reminders re-send the operator email ONLY: no new row, no fixit webhook,
// no new_alert socket emit. last_notified_at restamps so the next reminder
// is a full cadence away.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let serverMod, db, email, sent;
const DEV = 'c-remind';

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-remind-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-remind';
  process.env.AGENT_KEY = 'test-agent-key-remind';
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  delete require.cache[require.resolve('../email.js')];
  db = require('../db.js');
  email = require('../email.js');
  sent = [];
  email._setTransporterForTest({ sendMail: (msg) => { sent.push(msg); return Promise.resolve(); } });

  const company = db.createCompany({ name: 'RemindCo' });
  db.upsertClient({ id: DEV, name: 'Remind PC', status: 'online', companyId: company.id });

  delete require.cache[require.resolve('../index.js')];
  serverMod = require('../index.js');
  await new Promise((resolve) => {
    serverMod.server.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  await new Promise((r) => serverMod.server.close(r));
});

describe('remindOpenDeviceAlerts', () => {
  it('re-emails due open posture alerts with [REMINDER], restamps, skips resolved/fresh', async () => {
    const now = Date.now();
    const dueRow = db.insertAlert({ client_id: DEV, type: 'Firewall Disabled', severity: 'CRITICAL', detail: 'off', timestamp: now - 90_000_000, last_notified_at: now - 90_000_000 });
    db.insertAlert({ client_id: DEV, type: 'Antivirus Not Active', severity: 'CRITICAL', detail: 'none', timestamp: now, last_notified_at: now }); // fresh — not due
    const rowsBefore = db.getAlerts(200).length;

    const due = serverMod.remindOpenDeviceAlerts(() => now);
    await new Promise((r) => setTimeout(r, 50));

    expect(due.map((a) => a.id)).toEqual([dueRow.id]);
    expect(sent.length).toBe(1);
    expect(sent[0].subject.startsWith('[REMINDER] [CRITICAL] Firewall Disabled')).toBe(true);
    // email only: no new alert row
    expect(db.getAlerts(200).length).toBe(rowsBefore);
    // restamped → immediately re-running finds nothing due
    expect(db.getAlertById(dueRow.id).last_notified_at).toBe(now);
    expect(serverMod.remindOpenDeviceAlerts(() => now)).toEqual([]);
  });
});
