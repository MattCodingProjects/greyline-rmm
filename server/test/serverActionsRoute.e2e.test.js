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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-sa-route-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-sa';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  const db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: 'sa@x.com', passwordHash: await hashPassword('correct-horse-sa'), role: 'admin' });

  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));

  const login = await request(app).post('/api/auth/login').send({ email: 'sa@x.com', password: 'correct-horse-sa' });
  cookie = login.headers['set-cookie'][0];
});

describe('server-action types clear the /api/actions VALID_TYPES gate', () => {
  const payloadByType = {
    server_diagnostics: { report: 'disk' },
    disk_cleanup: { targets: ['temp'] },
    restart_service_tree: { name: 'W3SVC' },
    recycle_app_pool: { pool: 'DefaultAppPool' },
    iisreset: {},
  };
  for (const [type, payload] of Object.entries(payloadByType)) {
    it(`${type} is not rejected as an invalid type`, async () => {
      const res = await request(app).post('/api/actions')
        .set('Cookie', cookie)
        .send({ clientId: 'nonexistent-client', type, payload });
      const isInvalidTypeRejection = res.status === 400 && /Invalid type/.test(res.body.error || '');
      expect(isInvalidTypeRejection).toBe(false);
    });
  }
});
