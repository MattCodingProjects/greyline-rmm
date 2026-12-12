#!/usr/bin/env node
// Synthetic fleet generator — builds a valid ENCRYPTED greyline.json through the
// REAL db.js write path, at three tiers, plus a sidecar with the plaintext agent
// tokens + admin credentials the benches need. NEVER touches a real store: the
// output path is asserted inside --out and DB_FILE/DB_KEY are set here, before
// db.js is required.
//
// Usage: node scripts/perf/gen-synthetic-fleet.js --tier small|medium|large --out <dir> [--seed 42] [--force]
//
// Ordering note: the audit chain is generated FIRST (appendAuditEvent save()s the
// whole store on every entry — doing it while the store is tiny keeps generation
// fast); metrics/alerts/actions after (insertMetric doesn't save; insertAlert/
// insertAction each save() the (by-then-large) store on every call — that's the
// real db.js behaviour, not something this script can opt out of; one final
// save() closes it out).
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { mulberry32, pick, hex, parseArgs, assertInsideDir } = require('./lib.js');

const TIERS = {
  small:  { companies: 5,  devices: 10,  audit: 500  },
  medium: { companies: 20, devices: 50,  audit: 2000 },
  large:  { companies: 50, devices: 200, audit: 4000 },
};

const args = parseArgs(process.argv);
const tier = TIERS[args.tier];
if (!tier || !args.out) { console.error('usage: --tier small|medium|large --out <dir> [--seed N] [--force]'); process.exit(2); }
const outDir = path.resolve(args.out);
fs.mkdirSync(outDir, { recursive: true });
const dbFile = path.join(outDir, `greyline-${args.tier}.json`);
const sidecarFile = path.join(outDir, `sidecar-${args.tier}.json`);
assertInsideDir(dbFile, outDir); assertInsideDir(sidecarFile, outDir);
if (fs.existsSync(dbFile) && !args.force) { console.error(`${dbFile} exists (use --force)`); process.exit(3); }
if (args.force) { for (const f of [dbFile, `${dbFile}.bak`, sidecarFile]) { try { fs.unlinkSync(f); } catch {} } }

const seed = parseInt(args.seed || '42', 10);
const rng = mulberry32(seed);
const dbKey = 'perf-synthetic-' + hex(rng, 32);           // throwaway, deterministic

process.env.DB_FILE = dbFile;
process.env.DB_KEY = dbKey;
process.env.NODE_ENV = process.env.NODE_ENV || 'test';    // keep timers/alarms inert
const db = require('../../db.js');
const { hashAgentToken } = require('../../auth.js');
const { getImpact } = require('../../data/actionMeta.js');

const BASE_TS = Date.parse('2026-07-01T00:00:00Z');
const t0 = Date.now();

// 1) Audit chain first (store is smallest → save-per-append is cheapest here).
const AUDIT_TYPES = ['action_dispatched', 'action_result', 'action_blocked', 'kill_switch_toggled'];
for (let i = 0; i < tier.audit; i++) {
  db.appendAuditEvent(pick(rng, AUDIT_TYPES), 'perf-synthetic', { i, note: hex(rng, 12) });
}

// 2) Companies + devices + agent tokens.
const PLATFORMS = ['windows', 'darwin'];
const companies = [];
for (let c = 0; c < tier.companies; c++) {
  companies.push(db.createCompany({ name: `Perf Co ${String(c).padStart(3, '0')}` }));
}
const agents = [];
for (let d = 0; d < tier.devices; d++) {
  const clientId = `perf-${args.tier}-${String(d).padStart(4, '0')}`;
  const company = companies[d % companies.length];
  db.upsertClient({
    id: clientId, name: `PERF-PC-${d}`, companyId: company.id,
    platform: pick(rng, PLATFORMS), status: 'offline',
    last_seen: new Date(BASE_TS + d * 1000).toISOString(),
  });
  const token = hex(rng, 64);
  db.createAgentToken({ clientId, tokenHash: hashAgentToken(token) });
  agents.push({ clientId, token });

  // 24h of metrics at ~90s cadence (960 points, under the 1000 cap). insertMetric doesn't save().
  for (let m = 0; m < 960; m++) {
    db.insertMetric(clientId, {
      timestamp: new Date(BASE_TS + m * 90 * 1000).toISOString(),
      cpu: Math.round(rng() * 100), mem: Math.round(rng() * 100),
      disk: Math.round(50 + rng() * 40), loadRatio: +(rng() * 3).toFixed(2),
    });
  }
}

// 3) Alerts (mix open/resolved) + action history — spread across devices.
//
// Field names confirmed against real callers (not guessed):
//   - insertAlert: index.js's threat_alert handler calls
//     db.insertAlert({ ...data, client_id: clientId, timestamp: ts }) — the
//     agent-supplied payload (client-agent/security_monitor.py) carries
//     `severity` + `type` + `detail` (NOT `title`/`message`), and `timestamp`
//     is a numeric Date.now() epoch-ms, NOT an ISO string. client_id is
//     snake_case here (alerts), unlike actions below (camelCase clientId) —
//     a real inconsistency in the schema, preserved deliberately so later API
//     benches see the same shape production does.
for (let a = 0; a < tier.devices * 5; a++) {
  const ag = agents[a % agents.length];
  const ts = BASE_TS + a * 60000;
  const alert = db.insertAlert({
    client_id: ag.clientId, severity: pick(rng, ['CRITICAL', 'WARNING', 'INFO']),
    type: pick(rng, ['Disk Almost Full', 'Malware Process Detected', 'Windows Updates Overdue', 'Firewall Disabled']),
    detail: hex(rng, 24), timestamp: ts,
  });
  if (rng() < 0.6) db.resolveAlert(alert.id);
}
//   - insertAction: routes/actions.js's dispatch handler calls
//     db.insertAction({ id, clientId, type, payload, dispatchedAt, dispatchedBy,
//     status, impact }) — clientId is camelCase (unlike alerts' client_id).
//     `status` starts 'pending' and is later overwritten by updateActionResult
//     with stdout/stderr/exitCode/completedAt; synthesize both halves directly
//     here since we're seeding completed history, not simulating live dispatch.
const ACTION_TYPES = ['disk_usage', 'list_processes', 'network_diagnostic'];
for (let x = 0; x < tier.devices * 10; x++) {
  const ag = agents[x % agents.length];
  const type = pick(rng, ACTION_TYPES);
  const dispatchedAt = BASE_TS + x * 30000;
  db.insertAction({
    id: crypto.randomUUID(), clientId: ag.clientId, type, payload: {},
    dispatchedAt, dispatchedBy: 'perf-synthetic', status: 'success',
    impact: getImpact(type),
    stdout: hex(rng, 32), stderr: '', exitCode: 0, completedAt: dispatchedAt + 1200,
  });
}

// 4) Admin user for the benches (login via HTTP; ENFORCE_ADMIN_MFA=false at bench time).
const adminEmail = 'perf-admin@greyline.test';
const adminPassword = 'perf-' + hex(rng, 16);
// createUser signature: CHECK server/db.js + routes/auth.js registration path and
// create the user exactly the way the real registration/seed path does (hashed pw).
require('./createUserCompat.js')(db, adminEmail, adminPassword);

db.save();
fs.writeFileSync(sidecarFile, JSON.stringify({ tier: args.tier, seed, dbKey, adminEmail, adminPassword, agents }, null, 2));
console.log(`generated ${args.tier}: ${tier.companies} companies, ${tier.devices} devices, audit=${tier.audit} in ${Date.now() - t0}ms`);
console.log(`store: ${dbFile} (${(fs.statSync(dbFile).size / 1024 / 1024).toFixed(1)} MB)`);
