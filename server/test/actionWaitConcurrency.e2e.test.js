import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let app;
let db;
let cookie;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-wait-concurrency-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-wait-concurrency';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';
  process.env.ACTION_MAX_CONCURRENT_WAIT = '2';
  process.env.ACTION_TIMEOUT_MS = '1200'; // no agent connected → sync waits resolve via timeout

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  delete require.cache[require.resolve('../routes/actions.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: 'wc@x.com', passwordHash: await hashPassword('correct-horse-waitc1'), role: 'admin' });
  const co = db.createCompany({ name: 'WaitCo' });
  db.upsertClient({ id: 'cl-wait', name: 'wait-1', companyId: co.id, status: 'online' });

  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));
  cookie = (await request(app).post('/api/auth/login').send({ email: 'wc@x.com', password: 'correct-horse-waitc1' })).headers['set-cookie'][0];
});

describe('concurrent wait:true cap', () => {
  it('rejects a wait:true request once the concurrent-hold cap is reached (503)', async () => {
    const fire = () => request(app).post('/api/actions')
      .set('Cookie', cookie)
      .send({ clientId: 'cl-wait', type: 'disk_usage', wait: true });

    // Cap=2 → with 3 simultaneous holds, exactly one is rejected with 503.
    const results = await Promise.all([fire(), fire(), fire()]);
    const statuses = results.map(r => r.status);
    const over = statuses.filter(s => s === 503).length;
    const held = statuses.filter(s => s === 200).length;
    expect(over).toBe(1);
    expect(held).toBe(2);
  }, 10000);

  it('a later wait:true succeeds once earlier holds have drained', async () => {
    const r = await request(app).post('/api/actions')
      .set('Cookie', cookie)
      .send({ clientId: 'cl-wait', type: 'disk_usage', wait: true });
    expect(r.status).toBe(200); // times out (no agent) but is not capped
  }, 10000);
});
