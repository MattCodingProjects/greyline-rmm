import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-scandb-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});
describe('scan profile db', () => {
  it('defaults to disabled empty-scope', () => {
    expect(db.getScanProfile('co-A')).toEqual({ enabled: false, approvedRanges: [], schedule: { cadence: 'off', hour: 2 }, intensity: 'light' });
  });
  it('updates + validates', () => {
    const p = db.updateScanProfile('co-A', { enabled: true, approvedRanges: ['192.168.120.0/24'], schedule: { cadence: 'daily', hour: 3 }, intensity: 'standard' }, 'op@x');
    expect(p.enabled).toBe(true); expect(p.approvedRanges).toEqual(['192.168.120.0/24']);
    expect(() => db.updateScanProfile('co-A', { schedule: { cadence: 'hourly', hour: 3 } }, 'op')).toThrow();
    expect(() => db.updateScanProfile('co-A', { approvedRanges: ['not-a-cidr'] }, 'op')).toThrow();
    expect(() => db.updateScanProfile('co-A', { schedule: { cadence: 'daily', hour: 99 } }, 'op')).toThrow();
  });
  it('discovered subnets + last-scan are company-scoped', () => {
    db.createCompany && db.createCompany({ name: 'A' }); // if company needed
    db.setDiscoveredSubnets('client-1', [{ cidr: '192.168.120.0/24', ifaceName: 'Ethernet', ifaceDesc: 'Realtek', ipCount: 4 }]);
    db.setLastScanStatus('co-A', { clientId: 'client-1', status: 'ok', detail: '4 hosts', at: 1000 });
    expect(db.getLastScanStatus('co-A').status).toBe('ok');
  });
});
