import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
let actionsRoute;

function app() {
  const a = express();
  a.use(express.json());
  const io = { to: () => ({ emit: () => {} }), emit: () => {} };
  a.use((req, _res, next) => { req.user = { role: 'admin' }; req.io = io; next(); });
  a.use('/api/actions', actionsRoute);
  return a;
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-meta-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-meta';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../routes/actions.js')];
  db = require('../db.js');
  actionsRoute = require('../routes/actions.js');
});

describe('GET /api/actions/meta', () => {
  it('returns the action metadata table', async () => {
    const res = await request(app()).get('/api/actions/meta');
    expect(res.status).toBe(200);
    expect(res.body.iisreset).toMatchObject({ blastRadius: 'high', reversible: false });
  });
});
