import { it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// C1 Task C2: PSR delivers the signed backup repo descriptor to the monitor, which
// stores it OPAQUELY on the client record (never verifies it — the agent does, against
// its baked key). Authed by a dedicated BACKUP_DESCRIPTOR_API_KEY bearer.
let app, db;
const KEY = 'psr-ingest-secret';
const SIGNED = { descriptor: { clientId: 'dev-1', repo: { endpoint: 'acct.r2', bucket: 'b1' }, keyId: 'psr-prod-1', issuedAt: 1000 }, sig: 'AAAA' };

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-brdi-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-brdi';
  process.env.NODE_ENV = 'test';
  process.env.BACKUP_DESCRIPTOR_API_KEY = KEY;
  for (const m of ['../db.js', '../routes/backupDescriptors.js']) { try { delete require.cache[require.resolve(m)]; } catch {} }
  db = require('../db.js');
  db.upsertClient({ id: 'dev-1', name: 'D1', companyId: 'co-1', status: 'online' });
  app = express();
  app.use(express.json());
  app.use(require('cookie-parser')());
  app.use('/api/backup-descriptors', require('../routes/backupDescriptors.js'));
});

it('stores the descriptor with a valid PSR key', async () => {
  const res = await request(app).post('/api/backup-descriptors')
    .set('Authorization', `Bearer ${KEY}`).send({ clientId: 'dev-1', ...SIGNED });
  expect(res.status).toBe(200);
  expect(db.getClient('dev-1').backupRepoDescriptor).toEqual(SIGNED);
});

it('rejects a wrong/absent key with 401', async () => {
  expect((await request(app).post('/api/backup-descriptors').send({ clientId: 'dev-1', ...SIGNED })).status).toBe(401);
  expect((await request(app).post('/api/backup-descriptors').set('Authorization', 'Bearer nope').send({ clientId: 'dev-1', ...SIGNED })).status).toBe(401);
});

it('404 for an unknown client', async () => {
  const res = await request(app).post('/api/backup-descriptors')
    .set('Authorization', `Bearer ${KEY}`)
    .send({ clientId: 'ghost', descriptor: { ...SIGNED.descriptor, clientId: 'ghost' }, sig: SIGNED.sig });
  expect(res.status).toBe(404);
});

it('400 for a malformed body (missing sig)', async () => {
  const res = await request(app).post('/api/backup-descriptors')
    .set('Authorization', `Bearer ${KEY}`).send({ clientId: 'dev-1', descriptor: SIGNED.descriptor });
  expect(res.status).toBe(400);
});

it('400 when the descriptor clientId does not match the route clientId (A1 binding)', async () => {
  // A validly-shaped descriptor for another device must not be pinnable onto dev-1.
  const cross = { descriptor: { ...SIGNED.descriptor, clientId: 'victim-2' }, sig: 'AAAA' };
  const res = await request(app).post('/api/backup-descriptors')
    .set('Authorization', `Bearer ${KEY}`).send({ clientId: 'dev-1', ...cross });
  expect(res.status).toBe(400);
  expect(db.getClient('dev-1').backupRepoDescriptor).toBeUndefined(); // not stored
});

it('400 for a malformed descriptor (non-string keyId / missing fields)', async () => {
  const bad = { descriptor: { ...SIGNED.descriptor, keyId: { evil: 1 } }, sig: 'AAAA' };
  const res = await request(app).post('/api/backup-descriptors')
    .set('Authorization', `Bearer ${KEY}`).send({ clientId: 'dev-1', ...bad });
  expect(res.status).toBe(400);
});

it('rejects a stale/replayed descriptor whose issuedAt is not newer (monotonicity)', async () => {
  // Store issuedAt:1000, then replay an OLDER validly-signed descriptor for the same
  // device — a trusted-credential holder must not be able to repoint a reinstalled
  // (pin-less) agent at a stale repo.
  await request(app).post('/api/backup-descriptors')
    .set('Authorization', `Bearer ${KEY}`).send({ clientId: 'dev-1', ...SIGNED });
  const stale = { descriptor: { ...SIGNED.descriptor, issuedAt: 500 }, sig: 'BBBB' };
  const res = await request(app).post('/api/backup-descriptors')
    .set('Authorization', `Bearer ${KEY}`).send({ clientId: 'dev-1', ...stale });
  expect(res.status).toBe(409);
  // Stored descriptor is unchanged (still the newer one).
  expect(db.getClient('dev-1').backupRepoDescriptor.descriptor.issuedAt).toBe(1000);

  // An equal issuedAt is also rejected (replay of the same descriptor).
  const equal = { descriptor: { ...SIGNED.descriptor, issuedAt: 1000 }, sig: 'CCCC' };
  expect((await request(app).post('/api/backup-descriptors')
    .set('Authorization', `Bearer ${KEY}`).send({ clientId: 'dev-1', ...equal })).status).toBe(409);

  // A strictly-newer descriptor is accepted (legitimate rotation).
  const newer = { descriptor: { ...SIGNED.descriptor, issuedAt: 2000 }, sig: 'DDDD' };
  const ok = await request(app).post('/api/backup-descriptors')
    .set('Authorization', `Bearer ${KEY}`).send({ clientId: 'dev-1', ...newer });
  expect(ok.status).toBe(200);
  expect(db.getClient('dev-1').backupRepoDescriptor.descriptor.issuedAt).toBe(2000);
});

it('records the ingestion in the tamper-evident audit chain (A2)', async () => {
  await request(app).post('/api/backup-descriptors')
    .set('Authorization', `Bearer ${KEY}`).send({ clientId: 'dev-1', ...SIGNED });
  const chain = db.getAuditChain(50);
  expect(chain.some(e => e.type === 'backup_repo_descriptor_ingested' && e.payload.clientId === 'dev-1')).toBe(true);
  expect(db.verifyAuditChain().ok).toBe(true);
});
