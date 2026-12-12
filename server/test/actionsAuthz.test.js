import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let assertCanActOn;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-authz-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-authz';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../routes/actions.js')];
  ({ assertCanActOn } = require('../routes/actions.js'));
});

const clientA = { id: 'c-a', companyId: 'co-a', status: 'online' };

describe('assertCanActOn', () => {
  it('404 when client missing', () => {
    expect(assertCanActOn({ role: 'orchestrator', companyId: 'co-a' }, null).code).toBe(404);
  });
  it('orchestrator allowed on own company device', () => {
    expect(assertCanActOn({ role: 'orchestrator', companyId: 'co-a' }, clientA).ok).toBe(true);
  });
  it('orchestrator 403 on other company device', () => {
    expect(assertCanActOn({ role: 'orchestrator', companyId: 'co-b' }, clientA).code).toBe(403);
  });
  it('admin session allowed anywhere', () => {
    expect(assertCanActOn({ role: 'admin', companyIds: [] }, clientA).ok).toBe(true);
  });
  it('scoped operator allowed inside companyIds', () => {
    expect(assertCanActOn({ role: 'operator', companyIds: ['co-a'] }, clientA).ok).toBe(true);
  });
  it('scoped operator 403 outside companyIds', () => {
    expect(assertCanActOn({ role: 'operator', companyIds: ['co-b'] }, clientA).code).toBe(403);
  });
});
