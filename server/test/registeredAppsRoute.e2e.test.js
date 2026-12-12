import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-regapps-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-regapps';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: 'regapps@x.com', passwordHash: await hashPassword('correct-horse-regapps'), role: 'admin' });

  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));

  const login = await request(app).post('/api/auth/login').send({ email: 'regapps@x.com', password: 'correct-horse-regapps' });
  cookie = login.headers['set-cookie'][0];
});

beforeEach(() => {
  db._resetForTests();
});

describe('GET /api/actions/registered-apps', () => {
  it('returns the registered app list when authenticated', async () => {
    const r = await request(app).get('/api/actions/registered-apps').set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body)).toBe(true);
    expect(r.body.find(a => a.key === 'chrome')).toEqual({ key: 'chrome', name: 'Google Chrome' });
  });

  it('rejects unauthenticated requests', async () => {
    const r = await request(app).get('/api/actions/registered-apps');
    expect(r.status).toBe(401);
  });
});
