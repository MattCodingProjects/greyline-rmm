// server/test/scan-socket.e2e.test.js — structure mirrors soc-socket.e2e.test.js
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import zlib from 'node:zlib';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let serverMod, ioClient, port, db;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-scansock-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-scansock';
  process.env.AGENT_KEY = 'legacy-key';
  process.env.PORT = '0'; process.env.NODE_ENV = 'test'; process.env.LLM_API_KEY = '';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../index.js')];
  serverMod = require('../index.js');
  db = require('../db.js');
  ioClient = require('socket.io-client');
  await new Promise((resolve) => { serverMod.server.listen(0, '127.0.0.1', () => { port = serverMod.server.address().port; resolve(); }); });
});
afterAll(async () => { await new Promise((r) => serverMod.server.close(r)); });

const scanPayload = {
  client: { company_name: 'ScanCo', audit_date: '2026-07-21T01:59:50.709600' },
  devices: [],
  flags: [{ severity: 'CRITICAL', category: 'SECURITY', device_ip: '192.168.1.50', message: 'CVE-2011-2523 affects vsftpd', recommendation: 'Replace. (CVSS 10.0)' }],
  summary: { total_devices: 13, risk_level: 'HIGH', risk_score: 90 },
  scan_metadata: { tool_version: '1.0.0' },
};

function connectAgent(clientId, token) {
  return ioClient.io(`http://127.0.0.1:${port}`, {
    transports: ['websocket'],
    query: { type: 'agent', clientId },
    auth: { token }, reconnection: false, timeout: 3000,
  });
}

it('a single-message scan_result over the socket is ingested for the mapped company', async () => {
  const { generateAgentToken, hashAgentToken } = require('../auth.js');
  const token = generateAgentToken();
  db.createAgentToken({ clientId: 'agent-scan-1', tokenHash: hashAgentToken(token) });
  const co = db.createCompany({ name: 'ScanCo' });
  db.upsertClient({ id: 'agent-scan-1', name: 'SCAN-PC', companyId: co.id });

  await new Promise((resolve, reject) => {
    const s = connectAgent('agent-scan-1', token);
    s.on('connect', () => {
      s.emit('scan_discovery', { subnets: [{ cidr: '192.168.1.0/24', ifaceName: 'Ethernet', ifaceDesc: 'Realtek', ipCount: 12 }] });
      s.emit('scan_result', scanPayload);
      setTimeout(() => { s.disconnect(); resolve(); }, 400);
    });
    s.on('connect_error', (e) => reject(new Error('connect failed: ' + e.message)));
  });

  const subnets = db.getDiscoveredSubnets(co.id);
  expect(subnets).toHaveLength(1);
  expect(subnets[0].cidr).toBe('192.168.1.0/24');

  const findings = db.getLatestScanFindings(co.id);
  expect(findings).toHaveLength(1);

  const chain = db.getAuditChain();
  const entry = [...chain].reverse().find((e) => e.type === 'scan_ingested_from_agent' && e.payload.companyId === co.id);
  expect(entry).toBeTruthy();

  const status = db.getLastScanStatus(co.id);
  expect(status.status).toBe('ok');
  expect(status.clientId).toBe('agent-scan-1');
});

it('a chunked (gzip) scan_result reassembles and ingests for the mapped company', async () => {
  const { generateAgentToken, hashAgentToken } = require('../auth.js');
  const token = generateAgentToken();
  db.createAgentToken({ clientId: 'agent-scan-2', tokenHash: hashAgentToken(token) });
  const co = db.createCompany({ name: 'ChunkCo' });
  db.upsertClient({ id: 'agent-scan-2', name: 'CHUNK-PC', companyId: co.id });

  const json = JSON.stringify(scanPayload);
  const gz = zlib.gzipSync(Buffer.from(json, 'utf8'));
  const b64 = gz.toString('base64');
  const half = Math.ceil(b64.length / 2);
  const chunks = [
    { seq: 0, total: 2, gz: b64.slice(0, half) },
    { seq: 1, total: 2, gz: b64.slice(half) },
  ];

  await new Promise((resolve, reject) => {
    const s = connectAgent('agent-scan-2', token);
    s.on('connect', () => {
      for (const c of chunks) s.emit('scan_result', c);
      setTimeout(() => { s.disconnect(); resolve(); }, 400);
    });
    s.on('connect_error', (e) => reject(new Error('connect failed: ' + e.message)));
  });

  const findings = db.getLatestScanFindings(co.id);
  expect(findings).toHaveLength(1);

  const status = db.getLastScanStatus(co.id);
  expect(status.status).toBe('ok');
});

it('an agent-side error scan_result ({status:"error",detail,target}) sets lastScanStatus to error without going through chunk/ingest', async () => {
  const { generateAgentToken, hashAgentToken } = require('../auth.js');
  const token = generateAgentToken();
  db.createAgentToken({ clientId: 'agent-scan-error', tokenHash: hashAgentToken(token) });
  const co = db.createCompany({ name: 'ErrorCo' });
  db.upsertClient({ id: 'agent-scan-error', name: 'ERROR-PC', companyId: co.id });

  await new Promise((resolve, reject) => {
    const s = connectAgent('agent-scan-error', token);
    s.on('connect', () => {
      s.emit('scan_result', { status: 'error', detail: 'target out of approved scope', target: '10.0.0.0/24' });
      setTimeout(() => { s.disconnect(); resolve(); }, 400);
    });
    s.on('connect_error', (e) => reject(new Error('connect failed: ' + e.message)));
  });

  const status = db.getLastScanStatus(co.id);
  expect(status.status).toBe('error');
  expect(status.detail).toBe('target out of approved scope');
  expect(status.clientId).toBe('agent-scan-error');

  // Never mistaken for a scan payload: no findings/ingest audit entry.
  const findings = db.getLatestScanFindings(co.id);
  expect(findings).toHaveLength(0);
  const chain = db.getAuditChain();
  const ingested = chain.find((e) => e.type === 'scan_ingested_from_agent' && e.payload.companyId === co.id);
  expect(ingested).toBeUndefined();
});

it('scan_result for an unmapped/unknown client never crashes the socket and sets no scan', async () => {
  const { generateAgentToken, hashAgentToken } = require('../auth.js');
  const token = generateAgentToken();
  db.createAgentToken({ clientId: 'agent-scan-ghost', tokenHash: hashAgentToken(token) });
  // No upsertClient with a companyId — device connects but maps to no company.

  await new Promise((resolve, reject) => {
    const s = connectAgent('agent-scan-ghost', token);
    s.on('connect', () => {
      s.emit('scan_result', scanPayload);
      setTimeout(() => { s.disconnect(); resolve(); }, 300);
    });
    s.on('connect_error', (e) => reject(new Error('connect failed: ' + e.message)));
  });

  const chain = db.getAuditChain();
  const entry = chain.find((e) => e.type === 'scan_ingested_from_agent' && e.payload.clientId === 'agent-scan-ghost');
  expect(entry).toBeUndefined();
  // Server is still alive for a subsequent connection (didn't crash).
  expect(serverMod.server.listening).toBe(true);
});

it('a corrupt scan_result payload for a MAPPED client never crashes the socket and sets last-scan status to error', async () => {
  const { generateAgentToken, hashAgentToken } = require('../auth.js');
  const token = generateAgentToken();
  db.createAgentToken({ clientId: 'agent-scan-corrupt', tokenHash: hashAgentToken(token) });
  const co = db.createCompany({ name: 'CorruptCo' });
  db.upsertClient({ id: 'agent-scan-corrupt', name: 'CORRUPT-PC', companyId: co.id });

  await new Promise((resolve, reject) => {
    const s = connectAgent('agent-scan-corrupt', token);
    s.on('connect', () => {
      // Chunk-shaped (seq/total valid) but the gz payload is not valid
      // base64-gzip — reassemble() will throw during gunzip, which must be
      // caught upstream of ingestAgentScan and recorded as an error, never
      // crash the process.
      s.emit('scan_result', { seq: 0, total: 1, gz: '!!!not-valid-base64-gzip!!!' });
      setTimeout(() => { s.disconnect(); resolve(); }, 400);
    });
    s.on('connect_error', (e) => reject(new Error('connect failed: ' + e.message)));
  });

  // Server is still alive (didn't crash) — the load-bearing safety property.
  expect(serverMod.server.listening).toBe(true);

  const status = db.getLastScanStatus(co.id);
  expect(status.status).toBe('error');
  expect(status.clientId).toBe('agent-scan-corrupt');
});

it('buildAgentConfig always includes scanProfile — company profile when mapped, disabled default otherwise', () => {
  const co = db.createCompany({ name: 'ScanProfileCo' });
  db.updateScanProfile(co.id, { enabled: true, approvedRanges: ['10.0.0.0/24'], intensity: 'light' });
  db.upsertClient({ id: 'agent-scan-cfg-mapped', name: 'CFG-MAPPED', companyId: co.id });
  db.upsertClient({ id: 'agent-scan-cfg-unmapped', name: 'CFG-UNMAPPED' });

  const mappedCfg = serverMod.buildAgentConfig('agent-scan-cfg-mapped');
  expect(mappedCfg.scanProfile).toEqual(db.getScanProfile(co.id));
  expect(mappedCfg.scanProfile.enabled).toBe(true);

  const unmappedCfg = serverMod.buildAgentConfig('agent-scan-cfg-unmapped');
  expect(unmappedCfg.scanProfile).toEqual({ enabled: false, approvedRanges: [], schedule: { cadence: 'off', hour: 2 }, intensity: 'light' });
});
