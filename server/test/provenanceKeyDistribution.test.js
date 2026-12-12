import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let serverMod, db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-provkeys-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-provkeys';
  process.env.NODE_ENV = 'test';
  process.env.PORT = '0';
  process.env.PSR_PROVENANCE_KEYS = JSON.stringify([{ keyId: 'k1', pub: 'AAAA' }]);
  for (const m of ['./db.js', './index.js']) delete require.cache[require.resolve('../' + m.slice(2))];
  serverMod = require('../index.js');
  db = require('../db.js');
  db._resetForTests();
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
});

describe('provenance key distribution', () => {
  it('includes provenanceKeys in the agent config', () => {
    const cfg = serverMod.buildAgentConfig('dev-1');
    expect(cfg.provenanceKeys).toEqual([{ keyId: 'k1', pub: 'AAAA' }]);
  });
});
