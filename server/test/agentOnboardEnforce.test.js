import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';

const require = createRequire(import.meta.url);
const ec = require('../enrollmentCodes.js');

const RAW_CODE = 'GRY-ABCD-EF12';

let app, db, psrClient;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-onboard-enforce-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-onboard-enforce';
  process.env.AGENT_KEY = 'boot-key-xyz';

  // IMPORTANT: Do NOT set ENFORCE_ENROLLMENT_CODES here;
  // individual tests will set/clear it before requiring routes.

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

/** Seed the fresh DB with a code pointing to the given companyId. */
function seedCode(companyId, opts = {}) {
  return db.createEnrollmentCode({
    codeHash: ec.hashEnrollmentCode(RAW_CODE),
    companyId,
    companyName: 'Seeded Co',
    maxUses: opts.maxUses ?? 10,
    expiresAt: opts.expiresAt ?? (Date.now() + 86_400_000),
    createdBy: 'test',
  });
}

const BASE_LEGACY = { bootstrapKey: 'boot-key-xyz', company: 'Test Co', clientId: 'c-legacy-1', personName: 'Sam', phone: '+27821234567' };
const BASE_CODE = { enrollmentCode: RAW_CODE, clientId: 'c-code-1', personName: 'Sam', phone: '+27821234567' };

describe('POST /api/agents/onboard — ENFORCE_ENROLLMENT_CODES flag', () => {
  describe('when ENFORCE_ENROLLMENT_CODES is unset (default)', () => {
    it('legacy onboard (bootstrapKey) → 200 (unchanged behavior)', async () => {
      expect(process.env.ENFORCE_ENROLLMENT_CODES).toBeUndefined();

      const res = await request(app).post('/api/agents/onboard').send(BASE_LEGACY);
      expect(res.status).toBe(200);
      expect(res.body.token).toMatch(/^[0-9a-f]{64}$/);
      expect(res.body.companyId).toBeTruthy();
    });

    it('code onboard → 200', async () => {
      const co = db.createCompany({ name: 'Real Corp' });
      seedCode(co.id);

      const res = await request(app).post('/api/agents/onboard').send(BASE_CODE);
      expect(res.status).toBe(200);
      expect(res.body.token).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('when ENFORCE_ENROLLMENT_CODES=1', () => {
    beforeEach(() => {
      process.env.ENFORCE_ENROLLMENT_CODES = '1';
      // Re-require routes to pick up the env var.
      delete require.cache[require.resolve('../routes/agents.js')];
      const express = require('express');
      app = express();
      app.use(express.json());
      app.use('/api/agents', require('../routes/agents.js'));
    });

    it('legacy onboard (bootstrapKey) → 403 enrollment code required', async () => {
      const res = await request(app).post('/api/agents/onboard').send(BASE_LEGACY);
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/enrollment code required/i);
    });

    it('no code + WRONG bootstrapKey → 403 (not 401 — no key-validity side-channel)', async () => {
      const res = await request(app).post('/api/agents/onboard').send({
        ...BASE_LEGACY,
        bootstrapKey: 'totally-wrong-key',
      });
      // The enforce gate must fire before the legacy key is even inspected,
      // so an invalid key returns the same 403 as a missing one (no leak).
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/enrollment code required/i);
    });

    it('code onboard → 200 (succeeds)', async () => {
      const co = db.createCompany({ name: 'Real Corp' });
      seedCode(co.id);

      const res = await request(app).post('/api/agents/onboard').send(BASE_CODE);
      expect(res.status).toBe(200);
      expect(res.body.token).toMatch(/^[0-9a-f]{64}$/);
      expect(res.body.companyId).toBe(co.id);
    });
  });

  describe('when ENFORCE_ENROLLMENT_CODES=true', () => {
    beforeEach(() => {
      process.env.ENFORCE_ENROLLMENT_CODES = 'true';
      // Re-require routes to pick up the env var.
      delete require.cache[require.resolve('../routes/agents.js')];
      const express = require('express');
      app = express();
      app.use(express.json());
      app.use('/api/agents', require('../routes/agents.js'));
    });

    it('legacy onboard (bootstrapKey) → 403 enrollment code required', async () => {
      const res = await request(app).post('/api/agents/onboard').send(BASE_LEGACY);
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/enrollment code required/i);
    });
  });
});
