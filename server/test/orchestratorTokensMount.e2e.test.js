import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const PROV_KEY = 'test-provision-key-e2e';
let app, db, generateAgentToken, hashAgentToken, deviceBearer;

beforeAll(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-otmount-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-otmount';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';
  process.env.PROVISION_API_KEY = PROV_KEY;

  for (const m of ['../db.js', '../auth.js', '../index.js']) delete require.cache[require.resolve(m)];
  db = require('../db.js');
  ({ generateAgentToken, hashAgentToken } = require('../auth.js'));

  // A device/service orchestrator bearer that must NOT be able to reach the provisioning router.
  const co = db.createCompany({ name: 'Acme' });
  deviceBearer = generateAgentToken();
  db.createOrchestratorToken({ companyId: co.id, tokenHash: hashAgentToken(deviceBearer) });

  ({ app } = require('../index.js'));
});

describe('orchestrator-token provisioning router — mount order & auth isolation (real app)', () => {
  it('200s for the PROVISION_API_KEY bearer (mounted before global requireAuth)', async () => {
    const res = await request(app).get('/api/orchestrator-tokens/status')
      .set('Authorization', `Bearer ${PROV_KEY}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.companies)).toBe(true);
  });

  it('401s for a device/orchestrator bearer (cannot reach the mint endpoint)', async () => {
    const res = await request(app).get('/api/orchestrator-tokens/status')
      .set('Authorization', `Bearer ${deviceBearer}`);
    expect(res.status).toBe(401);
  });

  it('401s with no auth', async () => {
    const res = await request(app).get('/api/orchestrator-tokens/status');
    expect(res.status).toBe(401);
  });

  it('401s for a device bearer on POST mint too', async () => {
    const res = await request(app).post('/api/orchestrator-tokens')
      .set('Authorization', `Bearer ${deviceBearer}`).send({ companyId: 'whatever' });
    expect(res.status).toBe(401);
  });
});
