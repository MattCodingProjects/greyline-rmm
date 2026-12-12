import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { issueAgentToken } from './helpers/agentSocketToken.js';

const require = createRequire(import.meta.url);

// SP2 signal bridge — threat_alert routing split: server-class signals go to
// PSR (the server brain, POST {PSR_BASE_URL}/alerts/ingest/greyline) with
// dedup + resolved pass-through; end-user-device alerts keep going to fixit
// (POST FIXIT_WEBHOOK_URL). Plus connect-time serverProfile push.
//
// The server loads index.js + the two webhook modules via node's CommonJS
// require (createRequire), which bypasses vitest's vi.mock interception, so we
// assert routing the same way the codebase's threatAlertWebhook test does:
// by stubbing global.fetch and partitioning captured requests by URL.

let serverMod, db, ioClient, port;

const PSR_BASE = 'http://psr.test';
const PSR_INGEST = `${PSR_BASE}/alerts/ingest/greyline`;
const FIXIT_URL = 'http://sidecar.test/alert';

let captured = [];
const psrCalls = () => captured.filter((c) => c.url === PSR_INGEST);
const fixitCalls = () => captured.filter((c) => c.url === FIXIT_URL);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connectAgent(clientId, clientName, sink) {
  const token = issueAgentToken(db, clientId);
  return new Promise((resolve, reject) => {
    const s = ioClient.io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      query: { type: 'agent', clientId, clientName: clientName || clientId },
      auth: { token },
      reconnection: false,
      timeout: 1500,
    });
    if (sink) s.on('config_update', (d) => sink.push(d));
    s.on('connect', () => resolve(s));
    s.on('connect_error', (e) => reject(new Error(e.message)));
  });
}

function disconnectAndWait(s) {
  return new Promise((resolve) => {
    s.on('disconnect', () => resolve());
    s.disconnect();
  });
}

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-signal-routing-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-signal-routing';
  process.env.AGENT_KEY = 'legacy-agent-key';
  process.env.FIXIT_WEBHOOK_URL = FIXIT_URL;
  process.env.FIXIT_WEBHOOK_SECRET = 'fixit-secret';
  process.env.PSR_BASE_URL = PSR_BASE;
  process.env.PSR_API_KEY = 'psr-test-key';
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../index.js')];
  delete require.cache[require.resolve('../fixitWebhook.js')];
  delete require.cache[require.resolve('../psrWebhook.js')];
  serverMod = require('../index.js');
  db = require('../db.js');
  ioClient = require('socket.io-client');

  await new Promise((resolve) => serverMod.server.listen(0, '127.0.0.1', () => {
    port = serverMod.server.address().port;
    resolve();
  }));
});

afterAll(async () => {
  await new Promise((resolve) => serverMod.server.close(resolve));
});

beforeEach(() => {
  db._resetForTests();
  captured = [];
  global.fetch = vi.fn(async (url, init) => {
    captured.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    return new Response('ok', { status: 200 });
  });
});

describe('threat_alert routing split (SP2)', () => {
  it('non-server threat_alert → fixit only, alert inserted', async () => {
    const s = await connectAgent('c-eu-1', 'EndUserPC');
    s.emit('threat_alert', { type: 'high_cpu', severity: 'high', title: 'CPU', message: 'x' });
    await sleep(250);

    const alerts = db.getAlerts(50).filter(a => a.client_id === 'c-eu-1');
    expect(alerts.length).toBe(1);
    expect(fixitCalls().length).toBe(1);
    expect(psrCalls().length).toBe(0);
    await disconnectAndWait(s);
  });

  it('server firing → PSR webhook + row inserted, fixit NOT called, new_alert NOT leaked to the agent socket', async () => {
    const s = await connectAgent('c-srv-1', 'SrvBox');
    db.updateClient('c-srv-1', { serverProfile: { isServer: true, watchedServices: ['Spooler'] } });
    const broadcasts = [];
    s.on('new_alert', (a) => broadcasts.push(a));

    s.emit('threat_alert', {
      category: 'server', kind: 'service_down', service: 'Spooler',
      title: 'Spooler down', status: 'firing', severity: 'CRITICAL', detail: 'stopped',
    });
    await sleep(250);

    const alerts = db.getAlerts(50).filter(a => a.client_id === 'c-srv-1');
    expect(alerts.length).toBe(1);
    expect(alerts[0].category).toBe('server');
    expect(alerts[0].kind).toBe('service_down');
    expect(alerts[0].service).toBe('Spooler');
    expect(alerts[0].title).toBe('Spooler down');
    expect(alerts[0].last_firing_at).toBeTypeOf('number');

    expect(fixitCalls().length).toBe(0);
    expect(psrCalls().length).toBe(1);
    const body = psrCalls()[0].body;
    expect(body.kind).toBe('service_down');
    expect(body.status).toBe('firing');
    expect(body.clientId).toBe('c-srv-1');

    // new_alert is a dashboard-facing broadcast; agent sockets must NOT receive
    // it (cross-tenant leak fix — see socketTenantScoping.test.js for the
    // positive, company-scoped dashboard-delivery contract).
    expect(broadcasts.length).toBe(0);
    await disconnectAndWait(s);
  });

  it('agent reconnect restamps last_firing_at on its open server alerts (staleness clock restarts)', async () => {
    // A laptop asleep past the staleness window must NOT get phantom-resolved
    // in the race between reconnect and its next probe refire: the connect
    // handler restarts the clock so the reaper gives it a full window.
    const staleTs = Date.now() - 10_000_000;
    const a = db.insertAlert({
      client_id: 'c-srv-touch', category: 'server', kind: 'updates_stale',
      title: 'Updates stale on MacBook', status: 'firing', severity: 'WARNING',
      timestamp: staleTs, last_firing_at: staleTs,
    });
    const before = Date.now();
    const s = await connectAgent('c-srv-touch', 'MacBook');
    await sleep(150);
    expect(db.getAlertById(a.id).last_firing_at).toBeGreaterThanOrEqual(before);
    expect(db.getAlertById(a.id).resolved).toBe(false);
    await disconnectAndWait(s);
  });

  it('refire of an open server signal → no second row, PSR re-called, last_firing_at advanced', async () => {
    const s = await connectAgent('c-srv-2', 'SrvBox2');
    db.updateClient('c-srv-2', { serverProfile: { isServer: true, watchedServices: ['Spooler'] } });
    s.emit('threat_alert', {
      category: 'server', kind: 'service_down', service: 'Spooler',
      title: 'Spooler down', status: 'firing', severity: 'CRITICAL',
    });
    await sleep(150);
    const afterFirst = db.getAlerts(50).filter(a => a.client_id === 'c-srv-2');
    expect(afterFirst.length).toBe(1);
    const firstFiring = afterFirst[0].last_firing_at;

    await sleep(20);
    s.emit('threat_alert', {
      category: 'server', kind: 'service_down', service: 'Spooler',
      title: 'Spooler down', status: 'firing', severity: 'CRITICAL',
    });
    await sleep(150);

    const afterSecond = db.getAlerts(50).filter(a => a.client_id === 'c-srv-2');
    expect(afterSecond.length).toBe(1); // no duplicate row
    expect(afterSecond[0].last_firing_at).toBeGreaterThanOrEqual(firstFiring);
    expect(psrCalls().length).toBe(2);
    await disconnectAndWait(s);
  });

  it('matching resolved → no new row, open row resolved, alert_updated NOT leaked to the agent socket, PSR called with resolved', async () => {
    const s = await connectAgent('c-srv-3', 'SrvBox3');
    db.updateClient('c-srv-3', { serverProfile: { isServer: true, watchedServices: ['Spooler'] } });
    const updates = [];
    s.on('alert_updated', (a) => updates.push(a));

    s.emit('threat_alert', {
      category: 'server', kind: 'service_down', service: 'Spooler',
      title: 'Spooler down', status: 'firing', severity: 'CRITICAL',
    });
    await sleep(150);
    expect(db.getAlerts(50).filter(a => a.client_id === 'c-srv-3').length).toBe(1);

    s.emit('threat_alert', {
      category: 'server', kind: 'service_down', service: 'Spooler',
      title: 'Spooler recovered', status: 'resolved', severity: 'CRITICAL',
    });
    await sleep(250);

    const alerts = db.getAlerts(50).filter(a => a.client_id === 'c-srv-3');
    expect(alerts.length).toBe(1); // no new row inserted
    expect(alerts[0].resolved).toBe(true);
    // alert_updated is dashboard-facing; the agent socket must NOT receive it.
    expect(updates.length).toBe(0);

    const last = psrCalls().at(-1).body;
    expect(last.status).toBe('resolved');
    await disconnectAndWait(s);
  });

  it('resolved with no matching open alert → no insert, no crash, PSR still called', async () => {
    const s = await connectAgent('c-srv-4', 'SrvBox4');
    db.updateClient('c-srv-4', { serverProfile: { isServer: true, watchedServices: ['Spooler'] } });
    s.emit('threat_alert', {
      category: 'server', kind: 'reboot_pending',
      title: 'reboot recovered', status: 'resolved', severity: 'WARNING',
    });
    await sleep(250);

    const alerts = db.getAlerts(50).filter(a => a.client_id === 'c-srv-4');
    expect(alerts.length).toBe(0);
    expect(psrCalls().length).toBe(1);
    expect(psrCalls()[0].body.status).toBe('resolved');
    await disconnectAndWait(s);
  });
});

describe('connect-time serverProfile push (SP2)', () => {
  it('agent receives config_update with serverProfile (and thresholds when companyId set)', async () => {
    const co = db.createCompany({ name: 'Acme SP' });
    db.upsertClient({ id: 'c-srv-prof', name: 'profbox', companyId: co.id, status: 'offline' });
    const profile = { isServer: true, watchedServices: ['Spooler'], eventLogScan: true, rebootCheck: true };
    db.updateClient('c-srv-prof', { serverProfile: profile });

    const received = [];
    const s = await connectAgent('c-srv-prof', 'profbox', received);
    await sleep(200);

    const push = received.find((d) => d.serverProfile !== undefined);
    expect(push).toBeTruthy();
    expect(push.serverProfile).toEqual(profile);
    expect(push.thresholds).toBeTruthy();
    await disconnectAndWait(s);
  });
});
