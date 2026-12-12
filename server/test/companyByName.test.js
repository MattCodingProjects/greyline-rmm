import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db;
beforeAll(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-cbn-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-cbn';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

describe('getCompanyByName', () => {
  it('matches case-insensitively and trims', () => {
    const created = db.createCompany({ name: 'Acme Bank' });
    expect(db.getCompanyByName('  acme bank ').id).toBe(created.id);
    expect(db.getCompanyByName('Nope')).toBeNull();
  });

  it('persists psrTenantId via createCompany and updateCompany', () => {
    const c = db.createCompany({ name: 'Beta Corp', psrTenantId: 't-beta' });
    expect(c.psrTenantId).toBe('t-beta');
    const u = db.updateCompany(c.id, { psrTenantId: 't-beta-2' });
    expect(u.psrTenantId).toBe('t-beta-2');
  });
});
