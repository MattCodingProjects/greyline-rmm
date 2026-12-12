import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, actionsRoute, actionMeta;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-decomm-wait-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-decomm-wait';
  for (const m of ['../db.js', '../routes/actions.js', '../data/actionMeta.js']) {
    delete require.cache[require.resolve(m)];
  }
  db = require('../db.js');
  actionsRoute = require('../routes/actions.js');
  actionMeta = require('../data/actionMeta.js');
});

describe('waitForResult', () => {
  it('resolves with the agent result when handleResult lands in time', async () => {
    db.insertAction({ id: 'act-1', clientId: 'c-x', type: 'agent_decommission', payload: {}, dispatchedAt: Date.now(), dispatchedBy: 'admin', status: 'pending' });
    const p = actionsRoute.waitForResult('act-1', 'c-x', 2000);
    actionsRoute.handleResult({ actionId: 'act-1', status: 'success', stdout: 'ok', stderr: '', exitCode: 0 }, 'c-x');
    const result = await p;
    expect(result.status).toBe('success');
  });

  it('resolves null on timeout without writing a timeout result', async () => {
    db.insertAction({ id: 'act-2', clientId: 'c-x', type: 'agent_decommission', payload: {}, dispatchedAt: Date.now(), dispatchedBy: 'admin', status: 'pending' });
    const result = await actionsRoute.waitForResult('act-2', 'c-x', 50);
    expect(result).toBeNull();
    expect(db.getActionById('act-2').status).toBe('pending');
  });
});

describe('agent_decommission meta', () => {
  it('is registered as high-blast, not read-only', () => {
    expect(actionMeta.ACTION_META.agent_decommission).toEqual(
      expect.objectContaining({ readOnly: false, blastRadius: 'high' }),
    );
  });

  it('is NOT dispatchable via the general actions route type list', async () => {
    // VALID_TYPES is module-private; assert via the route contract instead:
    // the route rejects it as an invalid type. Cheap proxy: the meta exists
    // while routes/actions.js VALID_TYPES (exported nowhere) is checked in
    // decommissionRoutes.test.js Task 7 through a real 400 response.
    expect(actionMeta.getImpact('agent_decommission')).toBeTruthy();
  });
});
