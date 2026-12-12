// server/test/scan-routes.e2e.test.js — structure mirrors soc-routes.e2e.test.js
import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let app, io, db, adminCookie, opCookie, coA, coB;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-scanroute-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-scanroute'; process.env.AGENT_KEY = 'x'; process.env.NODE_ENV = 'test';
  process.env.LLM_API_KEY = '';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  coA = db.createCompany({ name: 'Acme' });
  coB = db.createCompany({ name: 'Beta' });
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('correct-horse-admin1'), role: 'admin' });
  db.createUser({ email: 'op@x.com', passwordHash: await hashPassword('correct-horse-oper11'), role: 'operator', companyIds: [coA.id] });

  // Seed a discovered subnet for coA via a client so GET /profile can assert
  // discoveredSubnets is populated (covers db.getDiscoveredSubnets, which
  // Task 3 left without a direct route-level test).
  db.upsertClient({ id: 'client-1', companyId: coA.id, name: 'A-PC-1' });
  db.setDiscoveredSubnets('client-1', [{ cidr: '192.168.120.0/24', ifaceName: 'Ethernet', ifaceDesc: 'Realtek', ipCount: 4 }]);
  db.setLastScanStatus(coA.id, { clientId: 'client-1', status: 'ok', detail: '4 hosts', at: 1000 });

  delete require.cache[require.resolve('../index.js')];
  ({ app, io } = require('../index.js'));
  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
  opCookie = (await request(app).post('/api/auth/login').send({ email: 'op@x.com', password: 'correct-horse-oper11' })).headers['set-cookie'][0];
});

describe('scanning routes', () => {
  it('requires auth on every route (auth regression)', async () => {
    expect((await request(app).get('/api/security/scanning/profile?companyId=' + coA.id)).status).toBe(401);
    expect((await request(app).patch('/api/security/scanning/profile').send({ companyId: coA.id, patch: {} })).status).toBe(401);
    expect((await request(app).post('/api/security/scanning/scan-now').send({ companyId: coA.id, target: '192.168.120.0/24' })).status).toBe(401);
  });

  it('GET profile returns profile + discoveredSubnets + lastScan; scoped 404 on foreign company', async () => {
    const admin = await request(app).get('/api/security/scanning/profile?companyId=' + coA.id).set('Cookie', adminCookie);
    expect(admin.status).toBe(200);
    expect(admin.body.profile).toEqual({ enabled: false, approvedRanges: [], schedule: { cadence: 'off', hour: 2 }, intensity: 'light' });
    expect(admin.body.discoveredSubnets).toEqual([
      { clientId: 'client-1', cidr: '192.168.120.0/24', ifaceName: 'Ethernet', ifaceDesc: 'Realtek', ipCount: 4, reportedAt: expect.any(Number) },
    ]);
    expect(admin.body.lastScan).toMatchObject({ clientId: 'client-1', status: 'ok', detail: '4 hosts' });

    const op = await request(app).get('/api/security/scanning/profile?companyId=' + coA.id).set('Cookie', opCookie);
    expect(op.status).toBe(200);

    expect((await request(app).get('/api/security/scanning/profile?companyId=' + coB.id).set('Cookie', opCookie)).status).toBe(404);
  });

  it('PATCH profile updates approvedRanges, GET reflects it, and appends scan_scope_approved audit', async () => {
    const patch = await request(app).patch('/api/security/scanning/profile').set('Cookie', opCookie)
      .send({ companyId: coA.id, patch: { enabled: true, approvedRanges: ['192.168.120.0/24'], schedule: { cadence: 'daily', hour: 3 }, intensity: 'standard' } });
    expect(patch.status).toBe(200);
    expect(patch.body.approvedRanges).toEqual(['192.168.120.0/24']);

    const get = await request(app).get('/api/security/scanning/profile?companyId=' + coA.id).set('Cookie', opCookie);
    expect(get.body.profile.approvedRanges).toEqual(['192.168.120.0/24']);

    const chain = db.getAuditChain();
    const entry = [...chain].reverse().find((e) => e.type === 'scan_scope_approved' && e.payload.companyId === coA.id);
    expect(entry).toBeTruthy();

    expect((await request(app).patch('/api/security/scanning/profile').set('Cookie', opCookie).send({ companyId: coB.id, patch: {} })).status).toBe(404);
  });

  it('PATCH profile 422s on invalid input', async () => {
    const res = await request(app).patch('/api/security/scanning/profile').set('Cookie', adminCookie)
      .send({ companyId: coA.id, patch: { approvedRanges: ['not-a-cidr'] } });
    expect(res.status).toBe(422);
  });

  it('PATCH profile pushes a config_update {scanProfile} to every one of the company\'s agent rooms', async () => {
    // Approve→scan-now race fix: the agent must not have to wait for a
    // heartbeat reconcile to learn a new scanProfile. Spy on the real io
    // object's `to` (req.io === io) to capture the room + emitted payload
    // without needing a live socket connection.
    const emitted = [];
    const toSpy = vi.spyOn(io, 'to').mockImplementation((room) => ({
      emit: (event, payload) => emitted.push({ room, event, payload }),
    }));
    try {
      const res = await request(app).patch('/api/security/scanning/profile').set('Cookie', adminCookie)
        .send({ companyId: coA.id, patch: { intensity: 'standard' } });
      expect(res.status).toBe(200);

      // coA has exactly one client (client-1, seeded in beforeAll).
      const push = emitted.find((e) => e.room === 'agent:client-1' && e.event === 'config_update');
      expect(push).toBeTruthy();
      expect(push.payload).toEqual({ scanProfile: res.body });
    } finally {
      toSpy.mockRestore();
    }
  });

  it('POST scan-now 409s with scanning_disabled when the profile master switch is off', async () => {
    const coC = db.createCompany({ name: 'Gamma' });
    db.upsertClient({ id: 'client-c1', companyId: coC.id, name: 'C-PC-1' });
    // approvedRanges covers the target, but enabled stays at its false default.
    db.updateScanProfile(coC.id, { approvedRanges: ['10.9.9.0/24'] }, 'test-setup');

    const res = await request(app).post('/api/security/scanning/scan-now').set('Cookie', adminCookie)
      .send({ companyId: coC.id, target: '10.9.9.0/24' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'scanning_disabled' });
  });

  it('POST scan-now rejects an out-of-scope target (422) and accepts an in-scope one (200 dispatched, audited)', async () => {
    const outOfScope = await request(app).post('/api/security/scanning/scan-now').set('Cookie', opCookie)
      .send({ companyId: coA.id, target: '10.0.0.0/24' });
    expect(outOfScope.status).toBe(422);
    expect(outOfScope.body).toEqual({ error: 'out_of_scope' });

    const inScope = await request(app).post('/api/security/scanning/scan-now').set('Cookie', opCookie)
      .send({ companyId: coA.id, target: '192.168.120.0/24' });
    expect(inScope.status).toBe(200);
    // Company coA has one client (client-1, seeded in beforeAll), so scan_now
    // is dispatched to exactly one agent room.
    expect(inScope.body).toEqual({ dispatched: true, agents: 1 });

    const chain = db.getAuditChain();
    const entry = [...chain].reverse().find((e) => e.type === 'scan_dispatched' && e.payload.companyId === coA.id);
    expect(entry).toBeTruthy();
    expect(entry.payload.target).toBe('192.168.120.0/24');
  });

  it('POST scan-now 404s on a foreign company', async () => {
    expect((await request(app).post('/api/security/scanning/scan-now').set('Cookie', opCookie).send({ companyId: coB.id, target: '10.0.0.0/24' })).status).toBe(404);
  });
});
