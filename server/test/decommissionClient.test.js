import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, decommission, actionsRoute;

function fakeIo() {
  const emitted = [];
  const disconnected = [];
  return {
    emitted, disconnected,
    to: (room) => ({ emit: (ev, data) => emitted.push({ room, ev, data }) }),
    in: (room) => ({ disconnectSockets: (close) => disconnected.push({ room, close }) }),
    // socketEmit.broadcastClientList no-ops on stubs without .of — by design.
  };
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-decomm-cli-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-decomm-cli';
  delete process.env.GREYLINE_DISPATCH_HALT;
  for (const m of ['../db.js', '../routes/actions.js', '../decommission.js']) {
    delete require.cache[require.resolve(m)];
  }
  db = require('../db.js');
  actionsRoute = require('../routes/actions.js');
  decommission = require('../decommission.js');
});

function seedOnlineClient() {
  db.upsertClient({ id: 'c-old', name: 'Old PC', companyId: 'co-1', status: 'online', last_seen: Date.now() });
  db.createAgentToken({ clientId: 'c-old', tokenHash: 'h1' });
  db.createAgentToken({ clientId: 'c-old', tokenHash: 'h2' });
  db.insertAction({ id: 'a-hist', clientId: 'c-old', type: 'disk_usage', payload: {}, dispatchedAt: 1, dispatchedBy: 't', status: 'success' });
  db.setInstalledApps('c-old', [{ name: 'App' }], Date.now());
}

describe('decommissionClient — online device', () => {
  it('dispatches agent_decommission, revokes tokens, kicks sockets, purges, tombstones', async () => {
    seedOnlineClient();
    const io = fakeIo();
    const p = decommission.decommissionClient('c-old', { io, actor: 'admin@greyline' });
    // the stop action was emitted to the agent room
    const emit = io.emitted.find(e => e.ev === 'remote_action');
    expect(emit.room).toBe('agent:c-old');
    expect(emit.data.type).toBe('agent_decommission');
    // agent acks -> stopped: true
    actionsRoute.handleResult({ actionId: emit.data.actionId, status: 'success', stdout: 'ok', stderr: '', exitCode: 0 }, 'c-old');
    const result = await p;
    expect(result.stopped).toBe(true);
    expect(result.tokensRevoked).toBe(2);
    expect(db.getAgentTokensForClient('c-old')).toHaveLength(0);
    expect(io.disconnected[0].room).toBe('agent:c-old');
    expect(db.getClient('c-old')).toBeFalsy();
    expect(db.getActionById('a-hist')).toBeNull();
    expect(db.getInstalledApps('c-old')).toBeFalsy();
    const tomb = db.getTombstoneForClient('c-old');
    expect(tomb).toBeTruthy();
    expect(tomb.companyId).toBe('co-1');
    expect(result.tombstoneId).toBe(tomb.id);
  });

  it('relays the dashboard stopProvenance envelope unchanged and adopts its actionId', async () => {
    seedOnlineClient();
    const io = fakeIo();
    const stopProvenance = {
      actionId: 'op-signed-id',
      provenance: { signer: 'operator', keyId: 'k1', issuedAt: Date.now(), sig: 'zzz' },
    };
    const p = decommission.decommissionClient('c-old', { io, actor: 'admin@greyline', stopProvenance });
    const emit = io.emitted.find(e => e.ev === 'remote_action');
    expect(emit.data.actionId).toBe('op-signed-id');
    expect(emit.data.provenance).toEqual(stopProvenance.provenance);
    actionsRoute.handleResult({ actionId: 'op-signed-id', status: 'success', stdout: '', stderr: '', exitCode: 0 }, 'c-old');
    await p;
  });

  it('records a warning (not a failure) when the agent never acks', async () => {
    process.env.DECOMMISSION_STOP_WAIT_MS = '60';
    for (const m of ['../decommission.js']) delete require.cache[require.resolve(m)];
    decommission = require('../decommission.js');
    seedOnlineClient();
    const result = await decommission.decommissionClient('c-old', { io: fakeIo(), actor: 'admin@greyline' });
    expect(result.stopped).toBe(false);
    expect(result.warnings.join(' ')).toMatch(/blocked/);
    expect(db.getTombstoneForClient('c-old')).toBeTruthy();
    delete process.env.DECOMMISSION_STOP_WAIT_MS;
  });
});

describe('decommissionClient — offline device', () => {
  it('skips the stop, still revokes + purges + tombstones with the offline warning', async () => {
    db.upsertClient({ id: 'c-off', name: 'Off PC', companyId: 'co-1', status: 'offline', last_seen: 1 });
    db.createAgentToken({ clientId: 'c-off', tokenHash: 'h3' });
    const io = fakeIo();
    const result = await decommission.decommissionClient('c-off', { io, actor: 'admin@greyline' });
    expect(io.emitted.find(e => e.ev === 'remote_action')).toBeUndefined();
    expect(result.stopped).toBe(false);
    expect(result.warnings.join(' ')).toMatch(/offline/);
    expect(result.tokensRevoked).toBe(1);
    expect(db.getTombstoneForClient('c-off')).toBeTruthy();
  });

  it('adds an R2 warning when a backupProfile.repoId exists', async () => {
    db.upsertClient({ id: 'c-bak', name: 'Bak PC', status: 'offline', last_seen: 1, backupProfile: { enabled: true, repoId: 'c-bak', paths: [], level: 'data', schedule: 'daily', retention: {} } });
    const result = await decommission.decommissionClient('c-bak', { io: fakeIo(), actor: 'a' });
    expect(result.warnings.join(' ')).toMatch(/R2 backup repo 'c-bak'/);
  });

  it('env dispatch halt skips the stop with a halt warning (device still blocked)', async () => {
    process.env.GREYLINE_DISPATCH_HALT = '1';
    seedOnlineClient();
    const io = fakeIo();
    const result = await decommission.decommissionClient('c-old', { io, actor: 'a' });
    expect(io.emitted.find(e => e.ev === 'remote_action')).toBeUndefined();
    expect(result.warnings.join(' ')).toMatch(/halted/);
    expect(db.getTombstoneForClient('c-old')).toBeTruthy();
    delete process.env.GREYLINE_DISPATCH_HALT;
  });
});
