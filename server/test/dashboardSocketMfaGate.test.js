// dashboardSocketMfaGate.test.js
//
// Verifies that the dashboard Socket.IO path enforces the MFA enrollment gate
// using the shared mfaEnrollmentRequired predicate — so an un-enrolled
// admin/operator cannot receive live fleet data over the socket even though
// their HTTP session cookie is valid.
//
// Enforcement is forced on (ENFORCE_ADMIN_MFA=true). Agent sockets must be
// unaffected because agents authenticate by token, not session cookie.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

const AGENT_KEY = 'test-agent-key-sock-mfa';
// Two separate admin users: one stays un-enrolled, one gets MFA enabled.
const UNENROLLED_EMAIL = 'unenrolled-sock@x.com';
const ENROLLED_EMAIL = 'enrolled-sock@x.com';
const PW = 'correct-horse-sock-mfa';

let serverMod, app, db, totp, ioClient, port;
let unenrolledCookie, enrolledCookie;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-sock-mfa-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-sock-mfa';
  process.env.AGENT_KEY = AGENT_KEY;
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';
  process.env.ENFORCE_ADMIN_MFA = 'true'; // force enforcement on

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  totp = require('../totp.js');
  const { hashPassword } = require('../auth.js');
  const hash = await hashPassword(PW);
  db.createUser({ email: UNENROLLED_EMAIL, passwordHash: hash, role: 'admin' });
  db.createUser({ email: ENROLLED_EMAIL, passwordHash: hash, role: 'admin' });

  delete require.cache[require.resolve('../index.js')];
  serverMod = require('../index.js');
  app = serverMod.app;
  ioClient = require('socket.io-client');

  await new Promise((resolve) => {
    serverMod.server.listen(0, '127.0.0.1', () => {
      port = serverMod.server.address().port;
      resolve();
    });
  });

  // Cookie for the un-enrolled admin — login succeeds (no MFA yet), session is valid,
  // but the user record has mfaEnabled: false so the socket gate must reject it.
  unenrolledCookie = (await request(app)
    .post('/api/auth/login')
    .send({ email: UNENROLLED_EMAIL, password: PW }))
    .headers['set-cookie'][0];

  // Enroll MFA for the enrolled admin, then complete the two-step login.
  // After enrollment: POST /api/auth/login → { mfaToken } (no cookie yet)
  //                   POST /api/auth/login/mfa → sets sid cookie.
  const preMfaCookie = (await request(app)
    .post('/api/auth/login')
    .send({ email: ENROLLED_EMAIL, password: PW }))
    .headers['set-cookie'][0];
  const setupRes = await request(app)
    .post('/api/auth/mfa/setup')
    .set('Cookie', preMfaCookie);
  const secret = setupRes.body.secret;
  await request(app)
    .post('/api/auth/mfa/enable')
    .set('Cookie', preMfaCookie)
    .send({ code: totp.totp(secret) });
  const step1 = await request(app)
    .post('/api/auth/login')
    .send({ email: ENROLLED_EMAIL, password: PW });
  const mfaLoginRes = await request(app)
    .post('/api/auth/login/mfa')
    .send({ mfaToken: step1.body.mfaToken, code: totp.totp(secret) });
  enrolledCookie = mfaLoginRes.headers['set-cookie'][0];
});

afterAll(async () => {
  delete process.env.ENFORCE_ADMIN_MFA;
  await new Promise((r) => serverMod.server.close(r));
});

function connectDashboard(cookie) {
  return new Promise((resolve) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'dashboard' },
      extraHeaders: { cookie },
      reconnection: false,
      timeout: 2000,
    });
    s.on('connect', () => { s.disconnect(); resolve({ ok: true }); });
    s.on('connect_error', (e) => resolve({ ok: false, err: e.message }));
  });
}

function connectAgent(clientId) {
  const token = issueAgentToken(db, clientId);
  return new Promise((resolve) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'agent', clientId },
      auth: { token },
      reconnection: false,
      timeout: 2000,
    });
    s.on('connect', () => { s.disconnect(); resolve({ ok: true }); });
    s.on('connect_error', (e) => resolve({ ok: false, err: e.message }));
  });
}

describe('dashboard socket MFA gate', () => {
  it('rejects an un-enrolled admin dashboard socket with mfa_enrollment_required', async () => {
    const r = await connectDashboard(unenrolledCookie);
    expect(r.ok).toBe(false);
    expect(r.err).toContain('mfa_enrollment_required');
  });

  it('accepts a dashboard socket connection for an enrolled admin', async () => {
    const r = await connectDashboard(enrolledCookie);
    expect(r.ok).toBe(true);
  });

  it('does NOT gate agent sockets (agent path is unaffected by MFA enforcement)', async () => {
    const r = await connectAgent('agent-mfa-gate-test');
    expect(r.ok).toBe(true);
  });
});
