// emailNotifyOpts.test.js — notifyIfNeeded opts: reminder subject, cooldown bypass.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, email, sent, client;

beforeAll(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-emailopts-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-emailopts';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../email.js')];
  db = require('../db.js');
  email = require('../email.js');

  sent = [];
  email._setTransporterForTest({ sendMail: (msg) => { sent.push(msg); return Promise.resolve(); } });

  const company = db.createCompany({ name: 'OptsCo' }); // notify defaults: enabled, CRITICAL+WARNING
  db.upsertClient({ id: 'c-opts', name: 'Opts PC', status: 'online', companyId: company.id });
  client = db.getClient('c-opts');
});

const alert = (over = {}) => ({
  id: 1, type: 'Firewall Disabled', severity: 'CRITICAL',
  detail: 'off', timestamp: Date.now(), ...over,
});

describe('notifyIfNeeded opts', () => {
  it('reminder: true prefixes the subject with [REMINDER]', async () => {
    email.notifyIfNeeded(alert(), client, { reminder: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(sent.length).toBe(1);
    expect(sent[0].subject.startsWith('[REMINDER] [CRITICAL] Firewall Disabled')).toBe(true);
  });

  it('same key within 30-min cooldown is dropped unless bypassCooldown', async () => {
    const n0 = sent.length;
    email.notifyIfNeeded(alert({ type: 'Unexpected Shutdown', severity: 'WARNING' }), client);
    await new Promise((r) => setTimeout(r, 50));
    expect(sent.length).toBe(n0 + 1);

    // second within cooldown — dropped
    email.notifyIfNeeded(alert({ type: 'Unexpected Shutdown', severity: 'WARNING' }), client);
    await new Promise((r) => setTimeout(r, 50));
    expect(sent.length).toBe(n0 + 1);

    // bypass — sent
    email.notifyIfNeeded(alert({ type: 'Unexpected Shutdown', severity: 'WARNING' }), client, { bypassCooldown: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(sent.length).toBe(n0 + 2);
  });
});
