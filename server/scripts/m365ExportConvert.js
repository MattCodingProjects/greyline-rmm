// Convert a Microsoft Defender "Advanced hunting" EmailEvents export into the
// payload shape `POST /api/security/email/ingest` accepts.
//
// Why this exists: the runbook's Step 0c says "shape it to the provider
// payload", which is the one manual step where a hand-rolled conversion can
// silently mis-map — a portal CSV carries ~40 columns and quotes its Subject
// field, and the ingest wants seven specific keys.
//
// Two deliberate properties:
//   * Only the seven columns the shipped mapper reads are carried through, so a
//     converted payload holds no mailbox metadata beyond what triage needs.
//   * Clean mail (no ThreatTypes) is dropped, but COUNTED and reported — the
//     operator is never silently handed a smaller set than they exported.
//
// The module is split into a pure, testable core and a thin main() so tests can
// exercise real exports without touching the filesystem.
const fs = require('node:fs');
const path = require('node:path');

// Exactly the fields server/security/email/providers/m365.js reads. Keep in
// step with that mapper: a column added here that the mapper ignores would put
// unused recipient data into the payload for no benefit.
const REQUIRED_COLUMNS = [
  'Timestamp', 'NetworkMessageId', 'ThreatTypes', 'DeliveryAction',
  'SenderFromAddress', 'RecipientEmailAddress', 'Subject',
];

// Mirrors MAX_EVENTS in server/security/email/schema.js. A larger payload is
// rejected outright, so the converter chunks rather than letting the operator
// discover the cap on upload.
const MAX_EVENTS = 2000;

/**
 * Parse CSV text into row objects keyed by the header line.
 *
 * Hand-rolled rather than pulling a dependency: the grammar needed here is
 * small (RFC 4180 quoting), and the export is operator-supplied text whose
 * quirks — CRLF, a UTF-8 BOM, commas and newlines inside quoted subjects — are
 * exactly what a naive split(',') gets wrong.
 *
 * @param {string} text
 * @returns {object[]} one object per data row
 */
function parseCsv(text) {
  const src = String(text).replace(/^﻿/, ''); // portal CSV is BOM-prefixed
  const rows = [];
  let field = '';
  let row = [];
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } // "" is a literal quote
        else inQuotes = false;
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"') { inQuotes = true; continue; }
    if (c === ',') { row.push(field); field = ''; continue; }
    if (c === '\r') continue;                          // CRLF -> LF
    if (c === '\n') { row.push(field); rows.push(row); field = ''; row = []; continue; }
    field += c;
  }
  // Flush a final line with no trailing newline.
  if (field !== '' || row.length) { row.push(field); rows.push(row); }

  // Drop blank lines (a trailing newline yields a single empty field).
  const nonEmpty = rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
  if (!nonEmpty.length) return [];
  const header = nonEmpty[0].map((h) => h.trim());
  return nonEmpty.slice(1).map((r) => {
    const o = {};
    header.forEach((h, j) => { o[h] = r[j] ?? ''; });
    return o;
  });
}

/**
 * Read rows out of an export that may be CSV, a JSON array, or one of the
 * wrapper shapes the hunting API returns.
 *
 * @param {string} text
 * @returns {object[]}
 */
function parseExport(text) {
  const trimmed = String(text).replace(/^﻿/, '').trim();
  if (!trimmed) throw new Error('export is empty');
  if (trimmed[0] === '[' || trimmed[0] === '{') {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    // The hunting API returns {Results:[...]}; Graph returns {value:[...]}.
    const wrapped = parsed.Results ?? parsed.value ?? parsed.results;
    if (Array.isArray(wrapped)) return wrapped;
    throw new Error('JSON export must be an array, or an object with a Results/value array');
  }
  return parseCsv(trimmed);
}

/**
 * Convert an export into ingest-ready payloads.
 *
 * @param {string} text raw export contents (CSV or JSON)
 * @param {{ maxEvents?: number }} [opts]
 * @returns {{ payloads: Array<{provider:'m365', events:object[]}>, stats: {rowsRead:number, cleanDropped:number, converted:number, chunks:number} }}
 */
function convertExport(text, { maxEvents = MAX_EVENTS } = {}) {
  const rows = parseExport(text);
  if (!rows.length) throw new Error('export has no rows (header only?)');

  const present = new Set(Object.keys(rows[0]));
  const missing = REQUIRED_COLUMNS.filter((c) => !present.has(c));
  if (missing.length) {
    throw new Error(
      `export is missing required column(s): ${missing.join(', ')}. ` +
      'Re-run the hunting query projecting exactly: ' + REQUIRED_COLUMNS.join(', '),
    );
  }

  // Clean mail carries no ThreatTypes. The shipped mapper drops it too, but
  // dropping here keeps the payload honest about what it contains — and the
  // count is surfaced so a shrunken set is never mistaken for a short export.
  const threats = rows.filter((r) => String(r.ThreatTypes ?? '').trim() !== '');
  const events = threats.map((r) => {
    const e = {};
    for (const c of REQUIRED_COLUMNS) e[c] = String(r[c] ?? '');
    return e;
  });

  const payloads = [];
  for (let i = 0; i < events.length; i += maxEvents) {
    payloads.push({ provider: 'm365', events: events.slice(i, i + maxEvents) });
  }

  return {
    payloads,
    stats: {
      rowsRead: rows.length,
      cleanDropped: rows.length - threats.length,
      converted: events.length,
      chunks: payloads.length,
    },
  };
}

function main() {
  const [input, outDir = '.'] = process.argv.slice(2);
  if (!input) {
    console.error('usage: node scripts/m365ExportConvert.js <export.csv|export.json> [outDir]');
    console.error('  Emits m365-payload-1.json … ready for POST /api/security/email/ingest');
    process.exit(2);
  }
  let result;
  try {
    result = convertExport(fs.readFileSync(input, 'utf8'));
  } catch (e) {
    console.error(`[m365-convert] ${e.message}`);
    process.exit(1);
  }
  const { payloads, stats } = result;
  fs.mkdirSync(outDir, { recursive: true });
  const written = payloads.map((p, i) => {
    const file = path.join(outDir, `m365-payload-${i + 1}.json`);
    fs.writeFileSync(file, JSON.stringify(p, null, 2));
    return file;
  });
  console.log(`[m365-convert] rows read: ${stats.rowsRead}`);
  console.log(`[m365-convert] clean mail dropped (no ThreatTypes): ${stats.cleanDropped}`);
  console.log(`[m365-convert] threat events converted: ${stats.converted}`);
  console.log(`[m365-convert] payload files: ${written.length}`);
  written.forEach((f) => console.log(`  ${f}`));
  if (!stats.converted) {
    console.log('[m365-convert] NOTE: no threat events found — the tenant may simply have none in the window.');
  }
}

if (require.main === module) main();

module.exports = { parseCsv, parseExport, convertExport, REQUIRED_COLUMNS, MAX_EVENTS };
