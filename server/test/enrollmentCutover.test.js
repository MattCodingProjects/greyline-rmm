import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';
const require = createRequire(import.meta.url);

// Enrollment-code cutover hardening: when ENFORCE_ENROLLMENT_CODES is on, ALL
// AGENT_KEY-based provisioning must be closed — not just the onboard legacy path.
// The /enroll endpoint (AGENT_KEY -> token, the agent self-heal path) was still
// open, which would leave a shared-secret door ajar after the cutover. Gate it too.
let app, db, psrClient;

function build() {
  const express = require('express');
  const a = express();
  a.use(express.json());
  a.use('/api/agents', require('../routes/agents.js'));
  return a;
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-cutover-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-cutover';
  process.env.AGENT_KEY = 'boot-key-xyz';
  delete process.env.ENFORCE_ENROLLMENT_CODES;
  for (const m of ['../db.js', '../psrClient.js', '../routes/agents.js', '../auth.js']) {
    delete require.cache[require.resolve(m)];
  }
  psrClient = require('../psrClient.js');
  vi.spyOn(psrClient, 'registerIdentity').mockResolvedValue({ tenantId: 't-1', personId: 'p-1' });
  db = require('../db.js');
  app = build();
});
afterEach(() => { delete process.env.ENFORCE_ENROLLMENT_CODES; });

describe('/enroll under ENFORCE_ENROLLMENT_CODES', () => {
  it('works with the AGENT_KEY when enforcement is OFF (default)', async () => {
    const res = await request(app).post('/api/agents/enroll').send({ clientId: 'd-1', legacyKey: 'boot-key-xyz' });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
  });

  it('is DISABLED (403) when enforcement is on — no AGENT_KEY token minting', async () => {
    process.env.ENFORCE_ENROLLMENT_CODES = '1';
    const res = await request(app).post('/api/agents/enroll').send({ clientId: 'd-1', legacyKey: 'boot-key-xyz' });
    expect(res.status).toBe(403);
    // No token was minted.
    expect(db.getAgentTokensForClient('d-1').length).toBe(0);
  });

  it('rejects under enforcement without inspecting the key (no side-channel)', async () => {
    process.env.ENFORCE_ENROLLMENT_CODES = '1';
    const wrong = await request(app).post('/api/agents/enroll').send({ clientId: 'd-1', legacyKey: 'totally-wrong' });
    const right = await request(app).post('/api/agents/enroll').send({ clientId: 'd-2', legacyKey: 'boot-key-xyz' });
    expect(wrong.status).toBe(403);
    expect(right.status).toBe(403); // same response whether the key is right or wrong
  });
});

describe('onboard legacy bootstrap path under enforcement (regression)', () => {
  it('rejects a codeless legacy onboard when enforcement is on', async () => {
    process.env.ENFORCE_ENROLLMENT_CODES = '1';
    const res = await request(app).post('/api/agents/onboard').send({
      bootstrapKey: 'boot-key-xyz', company: 'Acme', personName: 'Jane', phone: '+27821234567',
      clientName: 'JANE-PC', clientId: 'd-1',
    });
    expect(res.status).toBe(403);
  });
});
