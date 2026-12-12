import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Pentest/handoff Source-2: the daily reminder sweep emailed PER open row, so a condition
// with 3 duplicate open rows for one (client,type) sent 3 identical emails/day. The sweep
// must fan out ONE reminder per (client,type), while still stamping every row so the
// duplicates don't retrigger next tick.
let db, email, serverMod;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-remdedup-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-remdedup';
  process.env.AGENT_KEY = 'k';
  process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../email.js', '../index.js']) { try { delete require.cache[require.resolve(m)]; } catch {} }
  db = require('../db.js');
  email = require('../email.js');
  serverMod = require('../index.js');
  vi.spyOn(email, 'notifyIfNeeded').mockImplementation(() => {});
});

function seedDueAlert(clientId, type, tsAgeMs) {
  return db.insertAlert({
    client_id: clientId, type, severity: 'CRITICAL', category: 'device',
    detail: type, timestamp: Date.now() - tsAgeMs,
  });
}

describe('remindOpenDeviceAlerts — one reminder per (client,type)', () => {
  it('emails ONCE for 3 duplicate rows of one condition, but stamps all 3', () => {
    const two_days = 48 * 60 * 60 * 1000;
    const a1 = seedDueAlert('pc', 'Antivirus Not Active', two_days);
    const a2 = seedDueAlert('pc', 'Antivirus Not Active', two_days);
    const a3 = seedDueAlert('pc', 'Antivirus Not Active', two_days);

    serverMod.remindOpenDeviceAlerts();

    expect(email.notifyIfNeeded).toHaveBeenCalledTimes(1);            // one email, not three
    for (const a of [a1, a2, a3]) {
      expect(db.getAlertById(a.id).last_notified_at).toBeTypeOf('number'); // all stamped → no retrigger
    }
  });

  it('still emails once per DISTINCT (client,type)', () => {
    const two_days = 48 * 60 * 60 * 1000;
    seedDueAlert('pc', 'Antivirus Not Active', two_days);
    seedDueAlert('pc', 'Antivirus Not Active', two_days);   // duplicate of the above
    seedDueAlert('pc', 'Firewall Disabled', two_days);      // distinct type
    seedDueAlert('laptop', 'Antivirus Not Active', two_days); // distinct client

    serverMod.remindOpenDeviceAlerts();

    expect(email.notifyIfNeeded).toHaveBeenCalledTimes(3); // three distinct conditions
  });
});
