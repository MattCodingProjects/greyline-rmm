import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
let allowedClientIds;
let canSeeClient;
let allowedCompanyIds;
let canSeeCompany;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-scope-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-scope';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../middleware/scope.js')];
  db = require('../db.js');
  ({ allowedClientIds, canSeeClient, allowedCompanyIds, canSeeCompany } = require('../middleware/scope.js'));
  db.upsertClient({ id: 'a1', companyId: 'co-a', name: 'a1' });
  db.upsertClient({ id: 'a2', companyId: 'co-a', name: 'a2' });
  db.upsertClient({ id: 'b1', companyId: 'co-b', name: 'b1' });
});

describe('allowedClientIds', () => {
  it('admin is unrestricted (null)', () => {
    expect(allowedClientIds({ role: 'admin' })).toBeNull();
  });

  it('orchestrator is scoped to its single companyId, NOT the whole fleet', () => {
    const set = allowedClientIds({ role: 'orchestrator', companyId: 'co-a' });
    expect(set).toBeInstanceOf(Set);
    expect([...set].sort()).toEqual(['a1', 'a2']);
    expect(set.has('b1')).toBe(false);
  });

  it('operator is scoped to its companyIds', () => {
    const set = allowedClientIds({ role: 'operator', companyIds: ['co-b'] });
    expect([...set]).toEqual(['b1']);
  });

  it('canSeeClient enforces the orchestrator scope', () => {
    const orch = { role: 'orchestrator', companyId: 'co-a' };
    expect(canSeeClient(orch, 'a1')).toBe(true);
    expect(canSeeClient(orch, 'b1')).toBe(false);
  });
});

describe('allowedCompanyIds / canSeeCompany', () => {
  it('admin is unrestricted (null); operator scoped to companyIds; orchestrator to its companyId', () => {
    expect(allowedCompanyIds({ role: 'admin' })).toBeNull();
    expect([...allowedCompanyIds({ role: 'operator', companyIds: ['co-a', 'co-b'] })].sort()).toEqual(['co-a', 'co-b']);
    expect([...allowedCompanyIds({ role: 'orchestrator', companyId: 'co-a' })]).toEqual(['co-a']);
  });
  it('canSeeCompany enforces the set', () => {
    const op = { role: 'operator', companyIds: ['co-a'] };
    expect(canSeeCompany(op, 'co-a')).toBe(true);
    expect(canSeeCompany(op, 'co-b')).toBe(false);
    expect(canSeeCompany({ role: 'admin' }, 'anything')).toBe(true);
  });
});
