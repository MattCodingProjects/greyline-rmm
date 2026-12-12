import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';
const require = createRequire(import.meta.url);

// Regression for the pentest finding D1: /api/agents/onboard (legacy bootstrap path)
// unconditionally upserts an existing clientId into an attacker-supplied free-text
// company, revoking the real device's token and reassigning the device cross-tenant.
// A legitimate re-onboard (GUI retry) is always SAME-company; a cross-company
// re-onboard is a hijack and must be refused.
let app, db, psrClient;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-onboardhijack-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-onboardhijack';
  process.env.AGENT_KEY = 'boot-key-xyz';

  for (const m of ['../db.js', '../psrClient.js', '../routes/agents.js']) {
    delete require.cache[require.resolve(m)];
  }
  psrClient = require('../psrClient.js');
  vi.spyOn(psrClient, 'registerIdentity').mockResolvedValue({ tenantId: 't-1', personId: 'p-1' });

  const express = require('express');
  db = require('../db.js');
  app = express();
  app.use(express.json());
  app.use('/api/agents', require('../routes/agents.js'));
});

const base = {
  bootstrapKey: 'boot-key-xyz', personName: 'Jane', phone: '+27821234567', clientName: 'JANE-PC', os: 'win32',
};

describe('POST /api/agents/onboard — cross-company hijack', () => {
  it('allows same-company re-onboard (legit GUI retry)', async () => {
    await request(app).post('/api/agents/onboard').send({ ...base, clientId: 'dev-1', company: 'Acme Bank' });
    const res = await request(app).post('/api/agents/onboard').send({ ...base, clientId: 'dev-1', company: 'Acme Bank' });
    expect(res.status).toBe(200);
  });

  it('refuses to re-onboard an existing device into a DIFFERENT company', async () => {
    await request(app).post('/api/agents/onboard').send({ ...base, clientId: 'dev-1', company: 'Acme Bank' });
    const acme = db.getCompanyByName('Acme Bank');
    const realTokenId = db.getAgentTokensForClient('dev-1')[0].id;

    // Attacker holds AGENT_KEY, knows the clientId, tries to pull it into their company.
    const res = await request(app).post('/api/agents/onboard')
      .send({ ...base, clientId: 'dev-1', company: 'Attacker Co' });

    expect(res.status).toBe(403);
    // Device must remain in Acme Bank with its original token intact.
    expect(db.getClient('dev-1').companyId).toBe(acme.id);
    const tokens = db.getAgentTokensForClient('dev-1');
    expect(tokens.length).toBe(1);
    expect(tokens[0].id).toBe(realTokenId);
  });
});

describe('POST /api/agents/onboard — within-company owner hijack', () => {
  it('refuses a same-company re-onboard that changes the owner phone/name', async () => {
    await request(app).post('/api/agents/onboard').send({ ...base, clientId: 'dev-1', company: 'Acme Bank' });
    const realTokenId = db.getAgentTokensForClient('dev-1')[0].id;

    // Attacker holds AGENT_KEY + the (non-secret) clientId + the victim's company
    // name, and tries to rebind the device's helpdesk identity to their own number.
    const res = await request(app).post('/api/agents/onboard').send({
      ...base, clientId: 'dev-1', company: 'Acme Bank',
      personName: 'Mallory', phone: '+27999999999',
    });

    expect(res.status).toBe(403);
    // Owner identity untouched and the real device's token still intact.
    const c = db.getClient('dev-1');
    expect(c.ownerPhone).toBe('+27821234567');
    expect(c.ownerName).toBe('Jane');
    const tokens = db.getAgentTokensForClient('dev-1');
    expect(tokens.length).toBe(1);
    expect(tokens[0].id).toBe(realTokenId);
  });

  it('allows an owner change when the caller proves possession of the device token', async () => {
    const first = await request(app).post('/api/agents/onboard').send({ ...base, clientId: 'dev-1', company: 'Acme Bank' });
    const deviceToken = first.body.token;

    // Legit reassignment / typo-correction: the device holds its current token.
    const res = await request(app).post('/api/agents/onboard').send({
      ...base, clientId: 'dev-1', company: 'Acme Bank',
      personName: 'Jane Smith', phone: '+27820000000', deviceToken,
    });

    expect(res.status).toBe(200);
    const c = db.getClient('dev-1');
    expect(c.ownerPhone).toBe('+27820000000');
    expect(c.ownerName).toBe('Jane Smith');
  });

  it('rejects an owner change with a forged/foreign device token', async () => {
    await request(app).post('/api/agents/onboard').send({ ...base, clientId: 'dev-1', company: 'Acme Bank' });

    const res = await request(app).post('/api/agents/onboard').send({
      ...base, clientId: 'dev-1', company: 'Acme Bank',
      personName: 'Mallory', phone: '+27999999999', deviceToken: 'not-a-real-token',
    });

    expect(res.status).toBe(403);
    expect(db.getClient('dev-1').ownerPhone).toBe('+27821234567');
  });
});
