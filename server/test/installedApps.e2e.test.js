import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;

beforeAll(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-software-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-software';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

beforeEach(() => {
  db._resetForTests();
});

describe('installedApps storage', () => {
  it('set + get round-trips per client', () => {
    const apps = [
      { name: 'Chrome', version: '124.0', outdated: false, latestVersion: null },
      { name: 'Firefox', version: '127.0', outdated: false, latestVersion: null },
    ];
    db.setInstalledApps('c-a', apps, 1700000000000);
    const got = db.getInstalledApps('c-a');
    expect(got).toEqual({ apps, collectedAt: 1700000000000 });
  });

  it('getInstalledApps returns null for unknown client', () => {
    expect(db.getInstalledApps('c-unknown')).toBeNull();
  });

  it('aggregated returns one entry per unique app name', () => {
    db.setInstalledApps('c-a', [
      { name: 'Chrome',  version: '124.0', outdated: false, latestVersion: null },
      { name: 'Firefox', version: '127.0', outdated: false, latestVersion: null },
    ], 1);
    db.setInstalledApps('c-b', [
      { name: 'Chrome', version: '125.0', outdated: false, latestVersion: null },
    ], 2);

    const agg = db.getAggregatedInstalledApps();
    const chrome = agg.find(a => a.name === 'Chrome');
    expect(chrome).toBeTruthy();
    expect(chrome.versions.sort()).toEqual(['124.0', '125.0']);
    expect(chrome.devices).toHaveLength(2);
    expect(chrome.devices.map(d => d.clientId).sort()).toEqual(['c-a', 'c-b']);
  });

  it('aggregated dedupes versions and preserves outdated flag', () => {
    db.setInstalledApps('c-a', [
      { name: 'Chrome', version: '124.0', outdated: true,  latestVersion: '125.0' },
    ], 1);
    db.setInstalledApps('c-b', [
      { name: 'Chrome', version: '124.0', outdated: false, latestVersion: null },
    ], 2);
    const agg = db.getAggregatedInstalledApps();
    const chrome = agg.find(a => a.name === 'Chrome');
    expect(chrome.versions).toEqual(['124.0']);
    expect(chrome.devices.find(d => d.clientId === 'c-a').outdated).toBe(true);
    expect(chrome.devices.find(d => d.clientId === 'c-a').latestVersion).toBe('125.0');
    expect(chrome.devices.find(d => d.clientId === 'c-b').outdated).toBe(false);
  });

  it('memoizes the aggregate — same reference until a write invalidates it', () => {
    db.setInstalledApps('c-a', [
      { name: 'Chrome', version: '124.0', outdated: false, latestVersion: null },
    ], 1);

    const first = db.getAggregatedInstalledApps();
    const second = db.getAggregatedInstalledApps();
    // No mutation between calls → cached, identical reference.
    expect(second).toBe(first);

    // A write must invalidate the cache so the next read reflects it.
    db.setInstalledApps('c-b', [
      { name: 'Slack', version: '4.0', outdated: false, latestVersion: null },
    ], 2);
    const third = db.getAggregatedInstalledApps();
    expect(third).not.toBe(first);
    expect(third.map(a => a.name).sort()).toEqual(['Chrome', 'Slack']);
  });

  it('_resetForTests invalidates the aggregate cache', () => {
    db.setInstalledApps('c-a', [
      { name: 'Chrome', version: '124.0', outdated: false, latestVersion: null },
    ], 1);
    expect(db.getAggregatedInstalledApps()).toHaveLength(1);
    db._resetForTests();
    expect(db.getAggregatedInstalledApps()).toEqual([]);
  });
});

describe('handleResult ingestion', () => {
  let handleResult;
  beforeAll(() => {
    delete require.cache[require.resolve('../routes/actions.js')];
    ({ handleResult } = require('../routes/actions.js'));
  });

  it('persists installedApps on successful list_installed_apps action', () => {
    db.insertAction({
      id: 'act-1', clientId: 'c-a', type: 'list_installed_apps',
      payload: {}, dispatchedAt: 1, dispatchedBy: 'test', status: 'pending',
    });
    const apps = [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }];
    handleResult({
      actionId: 'act-1',
      status: 'success',
      stdout: JSON.stringify(apps),
      stderr: '',
      exitCode: 0,
    });
    expect(db.getInstalledApps('c-a').apps).toEqual(apps);
  });

  it('does NOT persist on failed action', () => {
    db.insertAction({
      id: 'act-2', clientId: 'c-b', type: 'list_installed_apps',
      payload: {}, dispatchedAt: 1, dispatchedBy: 'test', status: 'pending',
    });
    handleResult({
      actionId: 'act-2',
      status: 'error',
      stdout: '',
      stderr: 'scan failed',
      exitCode: 1,
    });
    expect(db.getInstalledApps('c-b')).toBeNull();
  });

  it('does NOT crash on malformed JSON stdout', () => {
    db.insertAction({
      id: 'act-3', clientId: 'c-c', type: 'list_installed_apps',
      payload: {}, dispatchedAt: 1, dispatchedBy: 'test', status: 'pending',
    });
    expect(() => handleResult({
      actionId: 'act-3',
      status: 'success',
      stdout: 'not json',
      stderr: '', exitCode: 0,
    })).not.toThrow();
    expect(db.getInstalledApps('c-c')).toBeNull();
  });

  it('does NOT persist for other action types', () => {
    db.insertAction({
      id: 'act-4', clientId: 'c-d', type: 'list_processes',
      payload: {}, dispatchedAt: 1, dispatchedBy: 'test', status: 'pending',
    });
    handleResult({
      actionId: 'act-4',
      status: 'success',
      stdout: JSON.stringify([{name: 'foo'}]),
      stderr: '', exitCode: 0,
    });
    expect(db.getInstalledApps('c-d')).toBeNull();
  });
});

describe('handleResult ownership binding', () => {
  let handleResult;
  beforeAll(() => {
    delete require.cache[require.resolve('../routes/actions.js')];
    ({ handleResult } = require('../routes/actions.js'));
  });

  it('accepts a result from the owning clientId', () => {
    db.insertAction({ id: 'own-1', clientId: 'dev-a', type: 'flush_dns', payload: {}, dispatchedAt: 1, dispatchedBy: 'test', status: 'pending' });
    const accepted = handleResult({ actionId: 'own-1', status: 'success', stdout: 'ok', stderr: '', exitCode: 0 }, 'dev-a');
    expect(accepted).toBe(true);
    expect(db.getActionById('own-1').status).toBe('success');
  });

  it('rejects a result reported by a different clientId and leaves the record untouched', () => {
    db.insertAction({ id: 'own-2', clientId: 'dev-a', type: 'flush_dns', payload: {}, dispatchedAt: 1, dispatchedBy: 'test', status: 'pending' });
    const accepted = handleResult({ actionId: 'own-2', status: 'success', stdout: 'forged', stderr: '', exitCode: 0 }, 'dev-evil');
    expect(accepted).toBe(false);
    expect(db.getActionById('own-2').status).toBe('pending');
  });

  it('rejects an unknown actionId when a clientId is supplied', () => {
    expect(handleResult({ actionId: 'does-not-exist', status: 'success' }, 'dev-a')).toBe(false);
  });

  it('skips the ownership check when no clientId is supplied (internal callers)', () => {
    db.insertAction({ id: 'own-3', clientId: 'dev-a', type: 'flush_dns', payload: {}, dispatchedAt: 1, dispatchedBy: 'test', status: 'pending' });
    expect(handleResult({ actionId: 'own-3', status: 'success', stdout: '', stderr: '', exitCode: 0 })).toBe(true);
    expect(db.getActionById('own-3').status).toBe('success');
  });
});

import request from 'supertest';

describe('GET /api/installed-apps/*', () => {
  let app;
  let cookie;
  beforeAll(async () => {
    delete require.cache[require.resolve('../auth.js')];
    delete require.cache[require.resolve('../index.js')];
    const { hashPassword } = require('../auth.js');
    db.createUser({ email: 'sw@x.com', passwordHash: await hashPassword('correct-horse-software'), role: 'admin' });
    ({ app } = require('../index.js'));
    const login = await request(app).post('/api/auth/login').send({ email: 'sw@x.com', password: 'correct-horse-software' });
    cookie = login.headers['set-cookie'][0];
  });

  beforeEach(() => {
    db._resetForTests();
  });

  it('GET /api/installed-apps/aggregate returns rollup', async () => {
    db.setInstalledApps('c-a', [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }], 1);
    const res = await request(app).get('/api/installed-apps/aggregate').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Chrome');
  });

  it('GET /api/installed-apps/client/:id returns snapshot', async () => {
    db.setInstalledApps('c-a', [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }], 1700);
    const res = await request(app).get('/api/installed-apps/client/c-a').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.apps).toHaveLength(1);
    expect(res.body.collectedAt).toBe(1700);
  });

  it('GET /api/installed-apps/client/:id returns 404 for unknown client', async () => {
    const res = await request(app).get('/api/installed-apps/client/nope').set('Cookie', cookie);
    expect(res.status).toBe(404);
  });

  it('routes require authentication', async () => {
    const res = await request(app).get('/api/installed-apps/aggregate');
    expect(res.status).toBe(401);
  });
});

describe('GET /api/installed-apps/* tenant scoping', () => {
  let app;
  let adminCookie;
  let tenantCookie;
  beforeAll(async () => {
    delete require.cache[require.resolve('../auth.js')];
    delete require.cache[require.resolve('../index.js')];
    const { hashPassword } = require('../auth.js');
    db.createUser({ email: 'admin2@x.com', passwordHash: await hashPassword('correct-horse-admin2'), role: 'admin' });
    db.createUser({ email: 'tenant@x.com', passwordHash: await hashPassword('correct-horse-tenant'), role: 'tenant', companyIds: ['co-1'] });
    ({ app } = require('../index.js'));
    const adminLogin = await request(app).post('/api/auth/login').send({ email: 'admin2@x.com', password: 'correct-horse-admin2' });
    adminCookie = adminLogin.headers['set-cookie'][0];
    const tenantLogin = await request(app).post('/api/auth/login').send({ email: 'tenant@x.com', password: 'correct-horse-tenant' });
    tenantCookie = tenantLogin.headers['set-cookie'][0];
  });

  beforeEach(() => {
    db._resetForTests();
    // Two clients in different companies, each with its own inventory.
    db.upsertClient({ id: 'c-mine', name: 'Mine', companyId: 'co-1' });
    db.upsertClient({ id: 'c-other', name: 'Other', companyId: 'co-2' });
    db.setInstalledApps('c-mine', [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }], 1);
    db.setInstalledApps('c-other', [{ name: 'Slack', version: '4.0', outdated: false, latestVersion: null }], 2);
  });

  it('admin sees all companies in aggregate', async () => {
    const res = await request(app).get('/api/installed-apps/aggregate').set('Cookie', adminCookie);
    expect(res.status).toBe(200);
    expect(res.body.map(a => a.name).sort()).toEqual(['Chrome', 'Slack']);
  });

  it('tenant only sees their own company in aggregate', async () => {
    const res = await request(app).get('/api/installed-apps/aggregate').set('Cookie', tenantCookie);
    expect(res.status).toBe(200);
    expect(res.body.map(a => a.name)).toEqual(['Chrome']);
    expect(res.body[0].devices.map(d => d.clientId)).toEqual(['c-mine']);
  });

  it('tenant can read a client in their company', async () => {
    const res = await request(app).get('/api/installed-apps/client/c-mine').set('Cookie', tenantCookie);
    expect(res.status).toBe(200);
    expect(res.body.apps[0].name).toBe('Chrome');
  });

  it('tenant gets 404 for a client outside their company (no existence leak)', async () => {
    const res = await request(app).get('/api/installed-apps/client/c-other').set('Cookie', tenantCookie);
    expect(res.status).toBe(404);
  });
});
