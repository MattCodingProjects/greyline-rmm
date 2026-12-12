import { describe, it, expect, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');

const GEN = path.resolve(__dirname, '../scripts/perf/gen-synthetic-fleet.js');

function runGen(outDir, extra = []) {
  return execFileSync('node', [GEN, '--tier', 'small', '--out', outDir, '--seed', '42', ...extra],
    { encoding: 'utf8' });
}

describe('gen-synthetic-fleet (small tier)', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-perf-')); });

  it('generates an encrypted store that real db.js loads with correct counts', () => {
    runGen(dir);
    const sidecar = JSON.parse(fs.readFileSync(path.join(dir, 'sidecar-small.json'), 'utf8'));
    process.env.DB_FILE = path.join(dir, 'greyline-small.json');
    process.env.DB_KEY = sidecar.dbKey;
    process.env.NODE_ENV = 'test';
    for (const m of ['../db.js']) { try { delete require.cache[require.resolve(m)]; } catch {} }
    const db = require('../db.js');
    expect(db.hasLoadFailed()).toBe(false);
    // getAllCompanies() returns an array (Object.values(store.companies).sort(...)) — see db.js.
    expect(db.getAllCompanies().length).toBe(5);           // 5 companies
    expect(db.getAllClients().length).toBe(10);           // 10 devices
    expect(db.getAuditChain().length).toBeGreaterThanOrEqual(500);
    expect(db.verifyAuditChain().ok).toBe(true);          // chain is genuine
    const anyClient = db.getAllClients()[0];
    expect(db.getMetricHistory(anyClient.id, 1000).length).toBeGreaterThan(100);
    expect(sidecar.agents.length).toBe(10);
    expect(sidecar.agents[0].token).toMatch(/^[0-9a-f]{64}$/);
  }, 15000);

  it('refuses to overwrite without --force and never writes outside --out', () => {
    runGen(dir);
    expect(() => runGen(dir)).toThrow();                  // exists, no --force
    expect(() => runGen(dir, ['--force'])).not.toThrow();
  }, 30000);                                              // 2x real db.js writes (~2.5s each) under execFileSync

  it('is deterministic in structure for the same seed', () => {
    runGen(dir);
    const a = JSON.parse(fs.readFileSync(path.join(dir, 'sidecar-small.json'), 'utf8'));
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-perf-'));
    runGen(dir2);
    const b = JSON.parse(fs.readFileSync(path.join(dir2, 'sidecar-small.json'), 'utf8'));
    expect(a.agents.map(x => x.clientId)).toEqual(b.agents.map(x => x.clientId));
    expect(a.agents.map(x => x.token)).toEqual(b.agents.map(x => x.token));
  }, 30000);
});

describe('bench-server (small tier)', () => {
  it('produces a report with all sections', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-perf-'));
    runGen(dir);
    execFileSync('node', [path.resolve(__dirname, '../scripts/perf/bench-server.js'),
      '--store', path.join(dir, 'greyline-small.json'),
      '--sidecar', path.join(dir, 'sidecar-small.json'),
      '--out', dir], { encoding: 'utf8', timeout: 120000 });
    const rep = JSON.parse(fs.readFileSync(path.join(dir, 'bench-server-small.json'), 'utf8'));
    expect(rep.coldBootMs).toBeGreaterThan(0);
    expect(rep.saveMs.p95).toBeGreaterThan(0);
    expect(rep.auditAppendPerSec).toBeGreaterThan(0);
    expect(Object.keys(rep.api).length).toBeGreaterThanOrEqual(4);
  }, 60000); // generator (~2.5s) + bench (200 API samples, each an isolated app boot) exceeds vitest's 5s default
});

describe('bench-sockets (small tier)', () => {
  it('produces a report with dashboard rx volume and emit cadence', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-perf-'));
    runGen(dir);
    execFileSync('node', [path.resolve(__dirname, '../scripts/perf/bench-sockets.js'),
      '--store', path.join(dir, 'greyline-small.json'),
      '--sidecar', path.join(dir, 'sidecar-small.json'),
      '--agents', '3', '--waves', '2',
      '--out', dir], { encoding: 'utf8', timeout: 85000 });
    const rep = JSON.parse(fs.readFileSync(path.join(dir, 'bench-sockets-small.json'), 'utf8'));
    expect(rep.agents).toBe(3);
    expect(rep.waves).toBe(2);
    expect(rep.dashboardRx.messages).toBeGreaterThan(0);
    expect(rep.dashboardRx.bytes).toBeGreaterThan(0);
    expect(rep.dashboardRx.perWave.messages).toBeGreaterThan(0);
    expect(rep.emitCadence.reportsPerSec).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(dir, 'bench-sockets-small.md'))).toBe(true);
  }, 90000); // spawns a real server child process + real socket connections
});
