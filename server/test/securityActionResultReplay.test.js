import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Regression for pentest finding A2: handleResult() overwrites an action's result
// unconditionally, so a rogue/duplicate socket can forge or re-write an
// action_result (mask a real failure, fabricate success) and inject multiple
// falsely-attributed entries into the audit chain. A resolved action must be
// immutable: the first result wins; later results (forged or duplicate) are no-ops.
let db, actions;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-actresult-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-actresult';
  process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../routes/actions.js']) delete require.cache[require.resolve(m)];
  db = require('../db.js');
  actions = require('../routes/actions.js');
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
  db.insertAction({ id: 'act-1', clientId: 'dev-1', type: 'reboot', payload: {}, dispatchedAt: Date.now(), status: 'pending' });
});

describe('handleResult — resolved actions are immutable', () => {
  it('accepts the first result and records it', () => {
    expect(actions.handleResult({ actionId: 'act-1', status: 'success', exitCode: 0 }, 'dev-1')).toBe(true);
    expect(db.getActionById('act-1').status).toBe('success');
  });

  it('rejects a second, differing result and does NOT overwrite the first', () => {
    actions.handleResult({ actionId: 'act-1', status: 'success', exitCode: 0 }, 'dev-1');
    const accepted = actions.handleResult({ actionId: 'act-1', status: 'error', exitCode: 1, stderr: 'forged' }, 'dev-1');
    expect(accepted).toBe(false);
    expect(db.getActionById('act-1').status).toBe('success'); // unchanged
    expect(db.getActionById('act-1').stderr || '').not.toContain('forged');
  });
});
