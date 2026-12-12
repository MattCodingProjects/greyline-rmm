import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';
const require = createRequire(import.meta.url);

let app, db, psrClient;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-decomm-enf-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-decomm-enf';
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

const good = {
  clientId: 'c-old-pc', bootstrapKey: 'boot-key-xyz', company: 'Old Corp',
  personName: 'Jane', phone: '+27821234567', clientName: 'OLD-PC', os: 'win32',
};

describe('onboard blocks', () => {
  it('403s a tombstoned clientId', async () => {
    db.addTombstone({ kind: 'device', clientId: 'c-old-pc', displayName: 'OLD-PC', decommissionedBy: 'a' });
    const res = await request(app).post('/api/agents/onboard').send(good);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('device decommissioned');
  });

  it('403s a tombstoned company name on the legacy path (case-insensitive)', async () => {
    db.addTombstone({ kind: 'company', companyId: 'co-9', companyName: 'Old Corp', displayName: 'Old Corp', decommissionedBy: 'a' });
    const res = await request(app).post('/api/agents/onboard').send({ ...good, clientId: 'c-brand-new', company: '  OLD CORP ' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('company decommissioned');
    expect(db.getCompanyByName('Old Corp')).toBeNull(); // must NOT find-or-create
  });

  it('onboards normally once the tombstone is lifted', async () => {
    const t = db.addTombstone({ kind: 'device', clientId: 'c-old-pc', displayName: 'OLD-PC', decommissionedBy: 'a' });
    db.removeTombstone(t.id);
    const res = await request(app).post('/api/agents/onboard').send(good);
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('enroll blocks', () => {
  it('403s a tombstoned clientId even with a valid legacy key', async () => {
    db.addTombstone({ kind: 'device', clientId: 'c-old-pc', displayName: 'OLD-PC', decommissionedBy: 'a' });
    const res = await request(app).post('/api/agents/enroll').send({ clientId: 'c-old-pc', legacyKey: 'boot-key-xyz' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('device decommissioned');
  });
});
