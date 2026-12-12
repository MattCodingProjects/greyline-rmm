import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';

const require = createRequire(import.meta.url);

let app;
beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-login-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-login';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  delete require.cache[require.resolve('../routes/auth.js')];

  const express = require('express');
  const cookieParser = require('cookie-parser');
  const authRoutes = require('../routes/auth.js');
  const db = require('../db.js');
  const { hashPassword } = require('../auth.js');

  app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRoutes);

  const hash = await hashPassword('correct-horse');
  db.createUser({ email: 'bob@example.com', passwordHash: hash, role: 'admin' });
});

describe('POST /api/auth/login', () => {
  it('sets a cookie on valid credentials', async () => {
    const res = await request(app).post('/api/auth/login')
      .send({ email: 'bob@example.com', password: 'correct-horse' });
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie'][0]).toMatch(/^sid=/);
    expect(res.headers['set-cookie'][0]).toMatch(/HttpOnly/);
    expect(res.headers['set-cookie'][0]).toMatch(/SameSite=Strict/);
    expect(res.body.user.email).toBe('bob@example.com');
  });

  it('returns 401 on wrong password', async () => {
    const res = await request(app).post('/api/auth/login')
      .send({ email: 'bob@example.com', password: 'nope' });
    expect(res.status).toBe(401);
  });

  it('returns 401 on unknown email', async () => {
    const res = await request(app).post('/api/auth/login')
      .send({ email: 'ghost@x.com', password: 'x' });
    expect(res.status).toBe(401);
  });
});
