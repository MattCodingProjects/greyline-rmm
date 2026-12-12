import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
let actionsRoute;

describe('handleResult persists pre-state', () => {
  beforeAll(() => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-pre-state-'));
    process.env.DB_FILE = path.join(tmp, 'greyline.json');
    process.env.DB_KEY = 'test-db-key-prestate';
    process.env.NODE_ENV = 'test';

    delete require.cache[require.resolve('../db.js')];
    db = require('../db.js');
    delete require.cache[require.resolve('../routes/actions.js')];
    actionsRoute = require('../routes/actions.js');
  });

  beforeEach(() => {
    db._resetForTests();
    db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
    db.insertAction({ id: 'a1', clientId: 'dev-1', type: 'restart_service', payload: { name: 'spooler' }, dispatchedAt: Date.now(), dispatchedBy: 'matt', status: 'pending' });
  });
  it('stores preState and reverseAction from the agent result', () => {
    actionsRoute.handleResult({
      actionId: 'a1', status: 'success', stdout: 'ok', stderr: '', exitCode: 0,
      pre_state: { service: 'spooler', was_running: true },
      reverse_action: { type: 'restart_service', payload: { name: 'spooler' } },
    }, 'dev-1');
    const rec = db.getActionById('a1');
    expect(rec.preState).toEqual({ service: 'spooler', was_running: true });
    expect(rec.reverseAction).toMatchObject({ type: 'restart_service' });
  });
});
