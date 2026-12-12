import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';

const require = createRequire(import.meta.url);

let app;
let db;
beforeAll(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-enroll-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-enroll';
  process.env.AGENT_KEY = 'legacy-agent-key-xyz';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../routes/agents.js')];

  const express = require('express');
  const agentsRoutes = require('../routes/agents.js');
  db = require('../db.js');

  app = express();
  app.use(express.json());
  app.use('/api/agents', agentsRoutes);
});

describe('POST /api/agents/enroll', () => {
  it('issues a token when legacy AGENT_KEY is provided', async () => {
    const res = await request(app).post('/api/agents/enroll')
      .send({ clientId: 'mac-01', legacyKey: 'legacy-agent-key-xyz' });
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.clientId).toBe('mac-01');
    const { hashAgentToken } = require('../auth.js');
    expect(db.getAgentTokenByHash(hashAgentToken(res.body.token))).toBeTruthy();
  });

  it('rejects wrong legacy key with 401', async () => {
    const res = await request(app).post('/api/agents/enroll')
      .send({ clientId: 'mac-02', legacyKey: 'nope' });
    expect(res.status).toBe(401);
  });

  it('rejects missing clientId with 400', async () => {
    const res = await request(app).post('/api/agents/enroll')
      .send({ legacyKey: 'legacy-agent-key-xyz' });
    expect(res.status).toBe(400);
  });
});
