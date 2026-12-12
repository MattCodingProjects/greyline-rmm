// server/test/scan-ingest.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import zlib from 'node:zlib';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, scanIngest;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-scaningest-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-scaningest';
  process.env.NODE_ENV = 'test';
  process.env.LLM_API_KEY = '';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../security/ingest.js')];
  delete require.cache[require.resolve('../security/scanIngest.js')];
  db = require('../db.js');
  scanIngest = require('../security/scanIngest.js');
});

// Spike-shaped scan payload (audit-tool 5-key JSON contract).
const scanPayload = {
  client: { company_name: 'Demo Co', audit_date: '2026-07-21T01:59:50.709600' },
  devices: [],
  flags: [{ severity: 'CRITICAL', category: 'SECURITY', device_ip: '192.168.1.50', message: 'CVE-2011-2523 affects vsftpd', recommendation: 'Replace. (CVSS 10.0)' }],
  summary: { total_devices: 13, risk_level: 'HIGH', risk_score: 90 },
  scan_metadata: { tool_version: '1.0.0' },
};

describe('scanIngest.reassemble', () => {
  it('passes a single-message payload object through unchanged', () => {
    expect(scanIngest.reassemble(scanPayload)).toEqual(scanPayload);
  });

  it('round-trips a gzip+chunked payload', () => {
    const json = JSON.stringify(scanPayload);
    const gz = zlib.gzipSync(Buffer.from(json, 'utf8'));
    const b64 = gz.toString('base64');
    // Split into three uneven chunks to exercise multi-chunk reassembly.
    const third = Math.ceil(b64.length / 3);
    const parts = [b64.slice(0, third), b64.slice(third, third * 2), b64.slice(third * 2)];
    // Emit out of order to prove reassemble sorts by seq before concatenating.
    const chunks = [
      { seq: 2, total: 3, gz: parts[2] },
      { seq: 0, total: 3, gz: parts[0] },
      { seq: 1, total: 3, gz: parts[1] },
    ];
    expect(scanIngest.reassemble(chunks)).toEqual(scanPayload);
  });

  it('round-trips a single-chunk gzip payload', () => {
    const json = JSON.stringify(scanPayload);
    const gz = zlib.gzipSync(Buffer.from(json, 'utf8'));
    const chunks = [{ seq: 0, total: 1, gz: gz.toString('base64') }];
    expect(scanIngest.reassemble(chunks)).toEqual(scanPayload);
  });

  it('refuses a gzip bomb: decompressed output past the cap throws (H3), never inflating unbounded', () => {
    // ~90 MB of highly-compressible zeros gzips to well under the 8 MB compressed
    // input cap, but decompresses past SCAN_MAX_DECOMPRESSED_BYTES (64 MB).
    const huge = Buffer.alloc(90 * 1024 * 1024, 0);
    const gz = zlib.gzipSync(huge);
    expect(gz.length).toBeLessThan(8 * 1024 * 1024); // passes the compressed-size bound
    const chunks = [{ seq: 0, total: 1, gz: gz.toString('base64') }];
    // Node throws RangeError once maxOutputLength is exceeded — ingestAgentScan catches it.
    expect(() => scanIngest.reassemble(chunks)).toThrow();
  });
});

describe('scanIngest.ingestAgentScan', () => {
  it('maps clientId -> companyId, ingests, and returns a scanId', async () => {
    const co = db.createCompany({ name: 'Acme' });
    db.upsertClient({ id: 'agent-1', name: 'AGENT-PC', companyId: co.id });

    const result = await scanIngest.ingestAgentScan({ payload: scanPayload, clientId: 'agent-1', db });
    expect(result).toBeTruthy();
    expect(result.companyId).toBe(co.id);
    expect(typeof result.scanId).toBe('string');

    const scan = db.getSecurityScan(result.scanId);
    expect(scan.findings).toHaveLength(1);

    const chain = db.getAuditChain();
    const entry = [...chain].reverse().find((e) => e.type === 'scan_ingested_from_agent' && e.payload.companyId === co.id);
    expect(entry).toBeTruthy();
    expect(entry.payload.scanId).toBe(result.scanId);

    const status = db.getLastScanStatus(co.id);
    expect(status.status).toBe('ok');
    expect(status.clientId).toBe('agent-1');
  });

  it('returns null and never throws for an unknown/unmapped clientId', async () => {
    await expect(scanIngest.ingestAgentScan({ payload: scanPayload, clientId: 'ghost-agent', db })).resolves.toBeNull();

    // Also unmapped: a client that exists but has no companyId.
    db.upsertClient({ id: 'orphan-1', name: 'ORPHAN' });
    await expect(scanIngest.ingestAgentScan({ payload: scanPayload, clientId: 'orphan-1', db })).resolves.toBeNull();

    const chain = db.getAuditChain();
    expect(chain.find((e) => e.type === 'scan_ingested_from_agent')).toBeUndefined();
  });
});
