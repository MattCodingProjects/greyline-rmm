import { it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// C1 Task C1: the monitor is a pure RELAY of the PSR-signed backup repo descriptor —
// it stores the opaque {descriptor,sig} on the client record and carries it in
// config_update. It never signs or mutates it.
let db, buildAgentConfig;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-brd-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-brd';
  process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../index.js']) { try { delete require.cache[require.resolve(m)]; } catch {} }
  db = require('../db.js');
  ({ buildAgentConfig } = require('../index.js'));
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
});

const SIGNED = { descriptor: { clientId: 'dev-1', repo: { endpoint: 'acct.r2', bucket: 'b1' }, keyId: 'psr-prod-1', issuedAt: 1000 }, sig: 'AAAA' };

it('updateClient persists backupRepoDescriptor', () => {
  db.updateClient('dev-1', { backupRepoDescriptor: SIGNED });
  expect(db.getClient('dev-1').backupRepoDescriptor).toEqual(SIGNED);
});

it('buildAgentConfig relays the descriptor verbatim when set', () => {
  db.updateClient('dev-1', { backupRepoDescriptor: SIGNED });
  expect(buildAgentConfig('dev-1').backupRepoDescriptor).toEqual(SIGNED);
});

it('buildAgentConfig yields null when no descriptor is set', () => {
  expect(buildAgentConfig('dev-1').backupRepoDescriptor).toBeNull();
});
