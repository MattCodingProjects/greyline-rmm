// socketTenantScoping.test.js
//
// Cross-tenant isolation on the Socket.IO broadcast path.
//
// The server pushes live fleet data (client_list, health_update, action_result,
// new_alert, alert_updated) to connected sockets. These broadcasts must be
// scoped:
//   - a dashboard operator sees ONLY devices in the companies on their user
//     record (admins see the whole fleet);
//   - an AGENT socket — which runs as root on a customer PC and is the crown-jewel
//     attack surface — must never receive another device's data at all.
//
// A fleet-wide io.emit() leaks every device's PII, metrics, and command output
// to every connected agent and to cross-company operators. These tests pin the
// scoped behaviour.

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

const AGENT_KEY = 'test-agent-key-tenant-scope';
const PW = 'correct-horse-tenant-scope';
const OP_A_EMAIL = 'op-a-scope@x.com';
const ADMIN_EMAIL = 'admin-scope@x.com';

// Two companies, one device each.
const COMP_A = 'comp-a-scope';
const COMP_B = 'comp-b-scope';
const DEV_A = 'dev-a1-scope';
const DEV_B = 'dev-b1-scope';

let serverMod, app, db, ioClient, port;
let opACookie, adminCookie;
const open = [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-tenant-scope-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-tenant-scope';
  process.env.AGENT_KEY = AGENT_KEY;
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  const hash = await hashPassword(PW);

  // Operator scoped to company A only; admin is unrestricted.
  db.createUser({ email: OP_A_EMAIL, passwordHash: hash, role: 'operator', companyIds: [COMP_A] });
  db.createUser({ email: ADMIN_EMAIL, passwordHash: hash, role: 'admin' });

  // One device per company.
  db.upsertClient({ id: DEV_A, name: 'Device A1', companyId: COMP_A, status: 'online' });
  db.upsertClient({ id: DEV_B, name: 'Device B1', companyId: COMP_B, status: 'online' });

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

  opACookie = (await request(app).post('/api/auth/login').send({ email: OP_A_EMAIL, password: PW }))
    .headers['set-cookie'][0];
  adminCookie = (await request(app).post('/api/auth/login').send({ email: ADMIN_EMAIL, password: PW }))
    .headers['set-cookie'][0];
});

afterEach(() => {
  while (open.length) {
    const s = open.pop();
    try { s.removeAllListeners(); s.disconnect(); } catch { /* ignore */ }
  }
});

afterAll(async () => {
  await new Promise((r) => serverMod.server.close(r));
});

function connectDashboard(cookie) {
  return new Promise((resolve, reject) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'dashboard' },
      extraHeaders: { cookie },
      reconnection: false,
      timeout: 2000,
    });
    open.push(s);
    s._clientLists = [];
    s.on('client_list', (l) => s._clientLists.push(l));
    s.on('connect', () => resolve(s));
    s.on('connect_error', (e) => reject(new Error(e.message)));
  });
}

function connectAgent(clientId) {
  const token = issueAgentToken(db, clientId);
  return new Promise((resolve, reject) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'agent', clientId },
      auth: { token },
      reconnection: false,
      timeout: 2000,
    });
    open.push(s);
    s.on('connect', () => resolve(s));
    s.on('connect_error', (e) => reject(new Error(e.message)));
  });
}

// Resolve the payload of the next matching event, or null after `ms`.
function waitFor(socket, event, predicate = () => true, ms = 400) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { socket.off(event, handler); resolve(null); }, ms);
    function handler(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    }
    socket.on(event, handler);
  });
}

async function firstClientList(s, ms = 600) {
  const start = Date.now();
  while (s._clientLists.length === 0 && (Date.now() - start) < ms) await sleep(20);
  return s._clientLists[0] ?? null;
}

describe('socket tenant scoping', () => {
  it('does NOT deliver a company-B health_update to a company-A operator', async () => {
    const dashA = await connectDashboard(opACookie);
    const agentB = await connectAgent(DEV_B);

    const leaked = waitFor(dashA, 'health_update', (p) => p.clientId === DEV_B);
    agentB.emit('health_report', { cpu: 12, mem: 30 });

    expect(await leaked).toBeNull();
  });

  it('DOES deliver a company-A health_update to a company-A operator', async () => {
    const dashA = await connectDashboard(opACookie);
    const agentA = await connectAgent(DEV_A);

    const received = waitFor(dashA, 'health_update', (p) => p.clientId === DEV_A);
    agentA.emit('health_report', { cpu: 5, mem: 20 });

    const payload = await received;
    expect(payload).not.toBeNull();
    expect(payload.clientId).toBe(DEV_A);
  });

  it('does NOT deliver any health_update to an agent socket (crown-jewel leak)', async () => {
    const agentB = await connectAgent(DEV_B);
    const agentA = await connectAgent(DEV_A);

    // Agent B must not see device A's telemetry — or anything but its own actions.
    const leaked = waitFor(agentB, 'health_update');
    agentA.emit('health_report', { cpu: 7, mem: 22 });

    expect(await leaked).toBeNull();
  });

  it('scopes the on-connect client_list to the operator\'s companies', async () => {
    const dashA = await connectDashboard(opACookie);
    const list = await firstClientList(dashA);

    expect(list).not.toBeNull();
    const ids = list.map((c) => c.id);
    expect(ids).toContain(DEV_A);
    expect(ids).not.toContain(DEV_B);
  });

  it('delivers the full fleet client_list to an admin', async () => {
    const dashAdmin = await connectDashboard(adminCookie);
    const list = await firstClientList(dashAdmin);

    expect(list).not.toBeNull();
    const ids = list.map((c) => c.id);
    expect(ids).toContain(DEV_A);
    expect(ids).toContain(DEV_B);
  });

  // REST-triggered broadcasts (PATCH/DELETE on clients/companies/alerts) go through
  // the same io instance and must be scoped identically to the socket-handler path.
  it('does NOT push a REST-triggered client_list to agent sockets', async () => {
    const agentB = await connectAgent(DEV_B);

    const leaked = waitFor(agentB, 'client_list');
    await request(app).patch(`/api/clients/${DEV_A}`).set('Cookie', adminCookie).send({ name: 'Renamed A1' });

    expect(await leaked).toBeNull();
  });

  it('scopes a REST-triggered client_list refresh to the operator\'s companies', async () => {
    const dashA = await connectDashboard(opACookie);
    await firstClientList(dashA); // drain the on-connect snapshot
    dashA._clientLists.length = 0;

    const next = waitFor(dashA, 'client_list');
    await request(app).patch(`/api/clients/${DEV_B}`).set('Cookie', adminCookie).send({ name: 'Renamed B1' });

    const list = await next;
    expect(list).not.toBeNull();
    const ids = list.map((c) => c.id);
    expect(ids).toContain(DEV_A);
    expect(ids).not.toContain(DEV_B);
  });
});
