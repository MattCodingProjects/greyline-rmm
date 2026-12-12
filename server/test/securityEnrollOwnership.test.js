import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';

const require = createRequire(import.meta.url);

// Regression tests for the pentest finding: /api/agents/enroll mints a token for
// an ARBITRARY clientId with only the shared AGENT_KEY, additively and with no
// ownership check — so an attacker holding AGENT_KEY (baked into every exe) can
// mint a second, valid token for a real device's clientId and impersonate it over
// Socket.IO (forge threat_alerts / action_results, etc.). A legitimate first-time
// enroll is always for a brand-new random uuid4 clientId that has no token yet.
let app;
let db;
beforeAll(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-enrollown-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-enrollown';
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

describe('POST /api/agents/enroll — ownership hardening', () => {
  it('still issues a token for a brand-new clientId (legit first-run)', async () => {
    const res = await request(app).post('/api/agents/enroll')
      .send({ clientId: 'fresh-uuid-01', legacyKey: 'legacy-agent-key-xyz' });
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses to mint a SECOND token for a clientId that already has an active token (anti-impersonation)', async () => {
    const { generateAgentToken, hashAgentToken } = require('../auth.js');
    // Simulate a real, already-provisioned device.
    const realToken = generateAgentToken();
    db.createAgentToken({ clientId: 'victim-device', tokenHash: hashAgentToken(realToken) });

    // Attacker holds AGENT_KEY and knows the victim's clientId.
    const res = await request(app).post('/api/agents/enroll')
      .send({ clientId: 'victim-device', legacyKey: 'legacy-agent-key-xyz' });

    expect(res.status).toBe(409);
    // The real device's token must remain the only valid one.
    expect(db.getAgentTokenByHash(hashAgentToken(realToken))).toBeTruthy();
  });
});
