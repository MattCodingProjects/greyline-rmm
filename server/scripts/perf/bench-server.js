#!/usr/bin/env node
// Server bench: cold boot / save() / audit-append throughput / API latency.
// Operates on a COPY of the given store inside --out (mutating benches never
// touch the input). Boots the app the same way the e2e tests do
// (test/auditAttestEndpoint.e2e.test.js): set env, require db.js fresh, then
// require index.js and log in over HTTP with the sidecar admin credentials.
//
// Usage: node scripts/perf/bench-server.js --store <greyline-tier.json> --sidecar <sidecar.json> --out <dir>
const { parseArgs, stats, assertInsideDir } = require('./lib.js');
const fs = require('node:fs'), path = require('node:path');

const args = parseArgs(process.argv);
if (!args.store || !args.sidecar || !args.out) {
  console.error('usage: --store <greyline-tier.json> --sidecar <sidecar.json> --out <dir>');
  process.exit(2);
}

const sidecar = JSON.parse(fs.readFileSync(args.sidecar, 'utf8'));
const outDir = path.resolve(args.out);
fs.mkdirSync(outDir, { recursive: true });
const workStore = path.join(outDir, `bench-work-${sidecar.tier}.json`);
assertInsideDir(workStore, outDir);
fs.copyFileSync(args.store, workStore);

process.env.DB_FILE = workStore;
process.env.DB_KEY = sidecar.dbKey;
process.env.NODE_ENV = 'test';
process.env.ENFORCE_ADMIN_MFA = 'false';
// index.js requires AGENT_KEY to be set (agent-socket auth) — not exercised by
// this bench, but boot refuses to start without it. Throwaway, deterministic.
process.env.AGENT_KEY = process.env.AGENT_KEY || 'perf-bench-agent-key';
// index.js runs `require('dotenv').config()` at module top level — silence
// dotenv 17's random startup "tip" logging so the bench output stays clean.
process.env.DOTENV_CONFIG_QUIET = 'true';

async function main() {
  // 1) cold boot: time the fresh require of db.js (load+decrypt+parse happens at require).
  let t = process.hrtime.bigint();
  const db = require('../../db.js');
  const coldBootMs = Number(process.hrtime.bigint() - t) / 1e6;
  if (db.hasLoadFailed()) { console.error('store failed to load'); process.exit(1); }

  // 2) save latency: 30 timed saves of the loaded store.
  const saveSamples = [];
  for (let i = 0; i < 30; i++) {
    t = process.hrtime.bigint();
    db.save();
    saveSamples.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  const saveMs = stats(saveSamples);

  // 2b) writeBurst: 100 sequential db.insertAlert() calls on the loaded store —
  // this is the exact write path Fix Task 6 (perf plan) targets: high-frequency
  // operational writers (alerts/actions/client-upserts/token-touch) currently
  // pay a full synchronous save() per call. Before the fix, perCallMs should
  // track saveMs.p50 above; after routing insertAlert through the debounced
  // scheduleSave(), perCallMs should collapse to microseconds (plus one
  // trailing debounced save this loop never waits for).
  const writeBurstClientId = sidecar.agents[0].clientId;
  t = process.hrtime.bigint();
  for (let i = 0; i < 100; i++) {
    db.insertAlert({
      client_id: writeBurstClientId, severity: 'WARNING',
      type: 'Perf Bench Write Burst', detail: `writeBurst-${i}`, timestamp: Date.now(),
    });
  }
  const writeBurstTotalMs = Number(process.hrtime.bigint() - t) / 1e6;
  const writeBurst = { totalMs: writeBurstTotalMs, perCallMs: writeBurstTotalMs / 100 };

  // 3) audit append throughput: 200 appends (each pays a full save()).
  t = process.hrtime.bigint();
  for (let i = 0; i < 200; i++) db.appendAuditEvent('perf_bench', 'bench', { i });
  const auditAppendPerSec = 200 / (Number(process.hrtime.bigint() - t) / 1e9);

  // 4) API latency: boot the real app ONCE (mirrors the e2e bootstrap — same
  // requires, db.js module cache is shared so index.js sees the exact store
  // mutated above), bind ONE listener, log in over HTTP with sidecar admin
  // creds to get a session cookie, then supertest each route 50x against the
  // already-listening server and report stats().
  //
  // Timed window = one request over the established listener (route handler +
  // JSON serialization + loopback transport). Passing a bare Express app to
  // supertest would make it listen()+close() a throwaway server INSIDE every
  // sample — tier-invariant socket setup/teardown that swamps the tier-scaling
  // signal — so we pass the pre-bound http server (supertest reuses a server
  // that is already listening).
  //
  // Rate limiters: index.js mounts a readLimiter (120/min, all of /api) and a
  // writeLimiter (30/min, also spanning GET /api/clients and GET /api/alerts)
  // that don't skip under NODE_ENV=test — only the login route's does. Both
  // key on req.ip (express-rate-limit default), and index.js sets
  // app.set('trust proxy', 1), so req.ip follows X-Forwarded-For. Each sampled
  // request sends a distinct synthetic XFF address, so no limiter key ever
  // sees more than one hit. Bench-only technique: sessions are keyed by the
  // sid cookie, not IP, so auth is unaffected, and nothing here touches
  // production code or weakens the limiter itself.
  const http = require('node:http');
  const request = require('supertest');
  delete require.cache[require.resolve('../../index.js')];
  const { app } = require('../../index.js');
  const listener = http.createServer(app);
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));

  let ipCounter = 0;
  const nextIp = () => { ipCounter++; return `10.0.${(ipCounter >> 8) & 255}.${ipCounter & 255}`; };

  const login = await request(listener).post('/api/auth/login')
    .set('X-Forwarded-For', nextIp())
    .send({ email: sidecar.adminEmail, password: sidecar.adminPassword });
  if (login.status !== 200 || !login.headers['set-cookie']) {
    console.error(`bench login failed: status=${login.status} body=${JSON.stringify(login.body)}`);
    process.exit(1);
  }
  const cookie = login.headers['set-cookie'][0];

  const sampleClientId = sidecar.agents[0].clientId;
  const ROUTES = {
    'GET /api/clients': '/api/clients',
    'GET /api/alerts': '/api/alerts',
    'GET /api/actions/recent': '/api/actions/recent',
    [`GET /api/metrics/:clientId/history`]: `/api/metrics/${sampleClientId}/history`,
  };

  const api = {};
  for (const [label, route] of Object.entries(ROUTES)) {
    const samples = [];
    for (let i = 0; i < 50; i++) {
      const req = request(listener).get(route).set('Cookie', cookie).set('X-Forwarded-For', nextIp());
      const rt = process.hrtime.bigint();
      const res = await req;
      samples.push(Number(process.hrtime.bigint() - rt) / 1e6);
      if (res.status !== 200) {
        console.error(`bench route ${label} returned status ${res.status}: ${JSON.stringify(res.body)}`);
        process.exit(1);
      }
    }
    const { p50, p95 } = stats(samples);
    api[label] = { p50, p95 };
  }
  await new Promise(resolve => listener.close(resolve));

  // 5) write bench-server-<tier>.json + .md via a small renderer.
  const report = { tier: sidecar.tier, generatedAt: new Date().toISOString(), coldBootMs, saveMs, writeBurst, auditAppendPerSec, api };

  const jsonPath = path.join(outDir, `bench-server-${sidecar.tier}.json`);
  const mdPath = path.join(outDir, `bench-server-${sidecar.tier}.md`);
  assertInsideDir(jsonPath, outDir);
  assertInsideDir(mdPath, outDir);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(mdPath, renderMarkdown(report));

  console.log(`wrote ${jsonPath}`);
  console.log(`wrote ${mdPath}`);
}

function renderMarkdown(r) {
  const apiRows = Object.entries(r.api)
    .map(([route, s]) => `| ${route} | ${s.p50.toFixed(2)} | ${s.p95.toFixed(2)} |`)
    .join('\n');
  return `# Server bench — ${r.tier} tier

Generated: ${r.generatedAt}

## coldBootMs

${r.coldBootMs.toFixed(2)} ms

## saveMs (30 calls)

| p50 | p95 | mean | n |
|---|---|---|---|
| ${r.saveMs.p50.toFixed(2)} | ${r.saveMs.p95.toFixed(2)} | ${r.saveMs.mean.toFixed(2)} | ${r.saveMs.n} |

## writeBurst (100 sequential db.insertAlert() calls)

| totalMs | perCallMs |
|---|---|
| ${r.writeBurst.totalMs.toFixed(2)} | ${r.writeBurst.perCallMs.toFixed(4)} |

## auditAppendPerSec (200 appends)

${r.auditAppendPerSec.toFixed(2)} appends/sec

## api (p50 / p95 ms, 50 requests each)

| route | p50 | p95 |
|---|---|---|
${apiRows}
`;
}

main().catch(e => { console.error(e); process.exit(1); });
