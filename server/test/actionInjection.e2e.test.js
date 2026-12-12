import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let app;
let cookie;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-e2e-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-e2e';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  const db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: 'e2e@x.com', passwordHash: await hashPassword('correct-horse-e2e'), role: 'admin' });

  // index.js should export `app`
  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));

  const login = await request(app).post('/api/auth/login').send({ email: 'e2e@x.com', password: 'correct-horse-e2e' });
  cookie = login.headers['set-cookie'][0];
});

describe('action injection is blocked at the API', () => {
  for (const p of [
    { type: 'kill_process', payload: { name: 'node; rm -rf /' } },
    { type: 'kill_process', payload: { name: '`whoami`' } },
    { type: 'restart_service', payload: { name: 'svc" & calc.exe' } },
    { type: 'run_command', payload: { command: 'ls' } },
    { type: 'reboot', payload: { delay: 'now' } },
  ]) {
    it(`rejects ${p.type} with payload ${JSON.stringify(p.payload)}`, async () => {
      const res = await request(app).post('/api/actions')
        .set('Cookie', cookie)
        .send({ clientId: 'any', ...p });
      expect(res.status).toBe(400);
    });
  }
});
