import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';
const require = createRequire(import.meta.url);

let app, db, psrClient;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-onboard-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-onboard';
  process.env.AGENT_KEY = 'boot-key-xyz';

  for (const m of ['../db.js', '../psrClient.js', '../routes/agents.js']) {
    delete require.cache[require.resolve(m)];
  }
  psrClient = require('../psrClient.js');
  vi.spyOn(psrClient, 'registerIdentity').mockResolvedValue({ tenantId: 't-acme', personId: 'p-1' });

  const express = require('express');
  db = require('../db.js');
  app = express();
  app.use(express.json());
  app.use('/api/agents', require('../routes/agents.js'));
});

describe('POST /api/agents/onboard', () => {
  const good = {
    clientId: 'c-jane-pc', bootstrapKey: 'boot-key-xyz', company: 'Acme Bank',
    personName: 'Jane Smith', phone: '+27821234567', clientName: 'JANE-PC', os: 'win32',
  };

  it('creates company, assigns device, issues token, links psrTenantId', async () => {
    const res = await request(app).post('/api/agents/onboard').send(good);
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^[0-9a-f]{64}$/);
    const company = db.getCompanyByName('Acme Bank');
    expect(company).toBeTruthy();
    expect(res.body.companyId).toBe(company.id);
    expect(res.body.tenantId).toBe('t-acme');
    expect(company.psrTenantId).toBe('t-acme');
    const client = db.getClient('c-jane-pc');
    expect(client.companyId).toBe(company.id);
    expect(client.ownerName).toBe('Jane Smith');
    expect(client.ownerPhone).toBe('+27821234567');
    expect(psrClient.registerIdentity).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'c-jane-pc', company: 'Acme Bank' }));
  });

  it('reuses an existing company (no duplicate)', async () => {
    const existing = db.createCompany({ name: 'Acme Bank' });
    const res = await request(app).post('/api/agents/onboard').send(good);
    expect(res.body.companyId).toBe(existing.id);
    expect(db.getAllCompanies().filter(c => c.name === 'Acme Bank').length).toBe(1);
  });

  it('rejects a bad bootstrap key with 401', async () => {
    const res = await request(app).post('/api/agents/onboard').send({ ...good, bootstrapKey: 'nope' });
    expect(res.status).toBe(401);
  });

  it('rejects missing fields with 400', async () => {
    const res = await request(app).post('/api/agents/onboard').send({ bootstrapKey: 'boot-key-xyz', clientId: 'c-x' });
    expect(res.status).toBe(400);
  });

  it('returns identityStatus pending when PSR fails (device still onboarded)', async () => {
    psrClient.registerIdentity.mockRejectedValueOnce(new Error('PSR register failed: HTTP 500'));
    const res = await request(app).post('/api/agents/onboard').send(good);
    expect(res.status).toBe(200);
    expect(res.body.identityStatus).toBe('pending');
    expect(res.body.token).toMatch(/^[0-9a-f]{64}$/);
    expect(db.getClient('c-jane-pc').companyId).toBe(db.getCompanyByName('Acme Bank').id);
  });

  it('is idempotent on re-run (same clientId)', async () => {
    await request(app).post('/api/agents/onboard').send(good);
    await request(app).post('/api/agents/onboard').send(good);
    expect(db.getAllClients().filter(c => c.id === 'c-jane-pc').length).toBe(1);
    expect(db.getAllCompanies().filter(c => c.name === 'Acme Bank').length).toBe(1);
    expect(db.getAgentTokensForClient('c-jane-pc').length).toBe(1);
  });

  it('returns 409 with a clear message when PSR reports a duplicate number', async () => {
    psrClient.registerIdentity.mockRejectedValueOnce(new Error('PSR register failed: HTTP 409 number already registered'));
    const res = await request(app).post('/api/agents/onboard').send(good);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already registered/i);
  });

  it('rejects malformed phone with 400', async () => {
    const res = await request(app).post('/api/agents/onboard').send({ ...good, phone: '0821234567' });
    expect(res.status).toBe(400);
  });

  it('revokes the previous token when re-onboarded', async () => {
    await request(app).post('/api/agents/onboard').send(good);
    const first = db.getAgentTokensForClient('c-jane-pc');
    await request(app).post('/api/agents/onboard').send(good);
    const after = db.getAgentTokensForClient('c-jane-pc');
    expect(after.length).toBe(1);
    expect(after[0].id).not.toBe(first[0].id);
  });
});

describe('GET /api/agents/companies (roster disclosure removed)', () => {
  // Pentest F3: the shared AGENT_KEY is baked into every exe, so this endpoint
  // leaked the entire customer company roster to anyone who extracts it. The
  // endpoint is removed; onboarding autocomplete degrades to manual entry.
  it('does NOT disclose the company roster even with a valid bootstrap key', async () => {
    db.createCompany({ name: 'Acme Bank' });
    db.createCompany({ name: 'Beta Corp' });
    const res = await request(app).get('/api/agents/companies').set('x-agent-key', 'boot-key-xyz');
    expect(res.status).toBe(404);
    // No company names anywhere in the response body.
    expect(JSON.stringify(res.body)).not.toContain('Acme Bank');
    expect(JSON.stringify(res.body)).not.toContain('Beta Corp');
  });
});
