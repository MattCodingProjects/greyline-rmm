import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';

const require = createRequire(import.meta.url);

let app;
let db;
let adminCookie;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-revoke-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-revoke';
  process.env.AGENT_KEY = 'legacy-for-revoke-test';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));
  db = require('../db.js');

  const { hashPassword } = require('../auth.js');
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('rock-solid-password'), role: 'admin' });
  const login = await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'rock-solid-password' });
  adminCookie = login.headers['set-cookie'][0];
});

describe('DELETE /api/agents/tokens/:id', () => {
  it('revokes a token (authenticated admin)', async () => {
    const { generateAgentToken, hashAgentToken } = require('../auth.js');
    const token = generateAgentToken();
    const rec = db.createAgentToken({ clientId: 'c1', tokenHash: hashAgentToken(token) });

    const res = await request(app).delete(`/api/agents/tokens/${rec.id}`).set('Cookie', adminCookie);
    expect(res.status).toBe(200);
    expect(db.getAgentTokenByHash(hashAgentToken(token))).toBeUndefined();
  });

  it('returns 401 without a session cookie', async () => {
    const res = await request(app).delete(`/api/agents/tokens/doesnt-matter`);
    expect(res.status).toBe(401);
  });
});
