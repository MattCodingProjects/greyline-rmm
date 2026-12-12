// server/security/scanIngest.js — agent-hosted scan reassembly + ingest glue.
//
// Agent-hosted scans reuse the SAME ingest pipeline as manually-uploaded audit
// reports (ingestAuditReport): the payload is the identical audit-tool 5-key
// JSON contract, just sourced from a scanning agent instead of a human upload.
const zlib = require('zlib');
const { ingestAuditReport } = require('./ingest.js');

// Cap on the DECOMPRESSED size of a reassembled scan payload. The socket
// handler bounds only the compressed input (SCAN_MAX_BYTES); without an output
// cap a compromised/buggy agent could send a small highly-compressible payload
// that inflates to gigabytes (gzip bomb), OOM-crashing or stalling the shared
// multi-tenant server. 64 MB is far above any real audit-tool JSON (which
// gzips small even for large fleets); Node throws RangeError past it, which
// ingestAgentScan already catches and records as an error status.
const SCAN_MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;

// Chunk protocol (exact shape, must match client-agent's build_scan_result):
// { seq: number, total: number, gz: base64-encoded gzip fragment }.
// total must be a positive integer and seq a valid index into it
// (0 <= seq < total) — a malformed/adversarial seq/total pair (negative,
// fractional, seq >= total, etc.) is NOT chunk-shaped and falls through to
// single-object passthrough instead of being accumulated.
function isChunk(x) {
  return !!x && typeof x === 'object' && typeof x.gz === 'string'
    && Number.isInteger(x.total) && x.total > 0
    && Number.isInteger(x.seq) && x.seq >= 0 && x.seq < x.total;
}

// Dechunk + gunzip a list of `{seq,total,gz}` chunks into the parsed payload
// object. A single-message payload (already a plain object, not a chunk
// list) passes through unchanged — the socket handler decides which shape it
// received before calling this.
function reassemble(chunks) {
  if (!Array.isArray(chunks)) return chunks; // already the payload object
  const ordered = [...chunks].sort((a, b) => a.seq - b.seq);
  const b64 = ordered.map((c) => c.gz).join('');
  const buf = Buffer.from(b64, 'base64');
  const json = zlib.gunzipSync(buf, { maxOutputLength: SCAN_MAX_DECOMPRESSED_BYTES }).toString('utf8');
  return JSON.parse(json);
}

// Resolve clientId -> companyId, ingest the scan via the shared pipeline, and
// record the outcome (audit event + last-scan status). NEVER throws — a bad
// payload or an unmapped client must not crash the multi-tenant socket
// process; both are logged and resolve to null instead.
async function ingestAgentScan({ payload, clientId, db }) {
  const client = db.getClient(clientId);
  const companyId = client?.companyId;
  if (!companyId) {
    console.warn(`[scan-ingest] scan_result from client with no company mapping: ${clientId} — dropped`);
    return null;
  }

  try {
    const result = await ingestAuditReport({ raw: payload, companyId, actor: 'agent:' + clientId, db });
    db.appendAuditEvent('scan_ingested_from_agent', 'agent:' + clientId, {
      scanId: result.scanId, companyId, clientId,
      total: result.total, newCount: result.newCount, resolvedCount: result.resolvedCount,
    });
    db.setLastScanStatus(companyId, {
      clientId, status: 'ok',
      detail: { total: result.total, newCount: result.newCount, resolvedCount: result.resolvedCount },
      at: Date.now(),
    });
    return { scanId: result.scanId, companyId };
  } catch (e) {
    console.warn(`[scan-ingest] ingest failed for client ${clientId}:`, e?.message);
    db.setLastScanStatus(companyId, { clientId, status: 'error', detail: e?.message || 'ingest failed', at: Date.now() });
    return null;
  }
}

module.exports = { reassemble, ingestAgentScan, isChunk, SCAN_MAX_DECOMPRESSED_BYTES };
