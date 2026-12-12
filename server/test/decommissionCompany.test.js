import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, decommission, psrClient;

function fakeIo() {
  const emitted = [];
  return {
    emitted,
    to: (room) => ({ emit: (ev, data) => emitted.push({ room, ev, data }) }),
    in: () => ({ disconnectSockets: () => {} }),
  };
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-db-decomm-co-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-decomm-co';
  process.env.DECOMMISSION_STOP_WAIT_MS = '60'; // devices never ack in tests — keep it fast
  for (const m of ['../db.js', '../psrClient.js', '../routes/actions.js', '../decommission.js']) {
    delete require.cache[require.resolve(m)];
  }
  db = require('../db.js');
  psrClient = require('../psrClient.js');
  vi.spyOn(psrClient, 'deregisterTenant').mockResolvedValue({ ok: true, removed: { people: 1, phones: 1, devices: 2 } });
  decommission = require('../decommission.js');
});

function seedCompany() {
  const co = db.createCompany({ name: 'Old Corp' });
  db.updateCompany(co.id, { psrTenantId: 't-old' });
  db.upsertClient({ id: 'c-1', name: 'PC One', companyId: co.id, status: 'offline', last_seen: 1 });
  db.upsertClient({ id: 'c-2', name: 'PC Two', companyId: co.id, status: 'offline', last_seen: 1 });
  db.upsertClient({ id: 'c-other', name: 'Keep', companyId: 'co-other', status: 'offline', last_seen: 1 });
  db.createOrchestratorToken({ companyId: co.id, tokenHash: 'oh1' });
  db.createEnrollmentCode({ codeHash: 'ch1', companyId: co.id, companyName: 'Old Corp', maxUses: 5, expiresAt: null, createdBy: 'a' });
  return co;
}

describe('decommissionCompany', () => {
  it('decommissions every device, revokes orch tokens + codes, deregisters PSR, deletes company, tombstones', async () => {
    const co = seedCompany();
    const out = await decommission.decommissionCompany(co.id, { io: fakeIo(), actor: 'admin@greyline' });
    expect(out.ok).toBe(true);
    expect(out.results.map(r => r.clientId).sort()).toEqual(['c-1', 'c-2']);
    expect(db.getClient('c-1')).toBeFalsy();
    expect(db.getClient('c-other')).toBeTruthy();
    expect(db.getOrchestratorTokensForCompany(co.id)).toHaveLength(0);
    expect(db.listEnrollmentCodes().filter(c => c.companyId === co.id && !c.revoked)).toHaveLength(0);
    expect(psrClient.deregisterTenant).toHaveBeenCalledWith('t-old');
    expect(out.company.psrDeregistered).toBe(true);
    expect(db.getCompany(co.id)).toBeNull();
    const tomb = db.getTombstoneForCompanyId(co.id);
    expect(tomb).toBeTruthy();
    expect(tomb.companyName).toBe('old corp'); // stored normalized
    expect(tomb.psrTenantId).toBe('t-old');
    expect(db.getTombstoneForClient('c-1')).toBeTruthy(); // per-device tombstones too
  });

  it('psrDeregistered is null (not false) when the company was never PSR-registered', async () => {
    const co = db.createCompany({ name: 'No PSR Corp' }); // no psrTenantId
    const out = await decommission.decommissionCompany(co.id, { io: fakeIo(), actor: 'a' });
    expect(out.ok).toBe(true);
    expect(out.company.psrDeregistered).toBeNull();
    expect(psrClient.deregisterTenant).not.toHaveBeenCalled();
  });

  it('PSR failure becomes a warning, never an abort', async () => {
    const co = seedCompany();
    psrClient.deregisterTenant.mockRejectedValueOnce(new Error('PSR deregister failed: HTTP 500'));
    const out = await decommission.decommissionCompany(co.id, { io: fakeIo(), actor: 'a' });
    expect(out.ok).toBe(true);
    expect(out.company.psrDeregistered).toBe(false);
    expect(out.warnings.join(' ')).toMatch(/PSR deregister failed/);
    expect(db.getCompany(co.id)).toBeNull(); // local block still completed
  });

  // FIX 3 (final-review): the company tombstone must exist BEFORE the flow's
  // awaits (device loop / PSR) so a same-name legacy onboard racing the flow
  // trips the tombstone guard immediately; and any device that slips into the
  // company mid-flow is re-swept (never orphaned by deleteCompany).
  it('writes the company tombstone before PSR is called and re-sweeps devices that appear mid-flow', async () => {
    const co = seedCompany();
    let tombAtPsrCall = null;
    psrClient.deregisterTenant.mockImplementation(async () => {
      tombAtPsrCall = db.getTombstoneForCompanyId(co.id);
      // Simulate a device that onboarded through the (now near-zero) race
      // window — it must not survive the flow as an unblocked orphan.
      db.upsertClient({ id: 'c-late', name: 'Late PC', companyId: co.id, status: 'offline', last_seen: 1 });
      return { ok: true, removed: {} };
    });
    const out = await decommission.decommissionCompany(co.id, { io: fakeIo(), actor: 'a' });
    expect(tombAtPsrCall).toBeTruthy(); // tombstone existed before the PSR await
    expect(tombAtPsrCall.companyName).toBe('old corp');
    expect(db.getAllClients().filter(c => c.companyId === co.id)).toHaveLength(0); // straggler swept
    expect(db.getTombstoneForClient('c-late')).toBeTruthy();
    expect(out.results.map(r => r.clientId)).toContain('c-late');
    // still exactly one company tombstone, warnings carry the final aggregate
    const tombs = db.listTombstones().filter(t => t.kind === 'company' && t.companyId === co.id);
    expect(tombs).toHaveLength(1);
    expect(tombs[0].warnings.join(' ')).toMatch(/Late PC/);
  });

  it('re-run after company deletion retries PSR from the tombstone and clears the warning', async () => {
    const co = seedCompany();
    psrClient.deregisterTenant.mockRejectedValueOnce(new Error('PSR deregister failed: HTTP 500'));
    await decommission.decommissionCompany(co.id, { io: fakeIo(), actor: 'a' });
    const rerun = await decommission.decommissionCompany(co.id, { io: fakeIo(), actor: 'a' });
    expect(rerun.ok).toBe(true);
    expect(rerun.company.psrDeregistered).toBe(true);
    expect(psrClient.deregisterTenant).toHaveBeenCalledTimes(2);
    // still exactly one company tombstone, its warnings updated
    const tombs = db.listTombstones().filter(t => t.kind === 'company' && t.companyId === co.id);
    expect(tombs).toHaveLength(1);
    expect(tombs[0].warnings.join(' ')).not.toMatch(/PSR deregister failed/);
  });
});
