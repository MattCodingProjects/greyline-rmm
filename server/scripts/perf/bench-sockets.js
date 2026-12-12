#!/usr/bin/env node
// Socket fan-out bench: spawns the REAL server (a separate `node index.js`
// child process, not an in-process require like bench-server.js — this bench
// needs a real listening socket.io server so real socket.io-client transports
// exercise the actual wire path), connects N agent sockets + 1 dashboard
// socket, has each agent emit `health_report` once per wave, and measures how
// much the dashboard socket receives in return (fan-out volume) plus the
// bench's own emit cadence (offered load — NOT server capacity).
//
// Usage: node scripts/perf/bench-sockets.js --store <greyline-tier.json> --sidecar <sidecar.json> --agents N --waves W --out <dir>
const { parseArgs, assertInsideDir } = require('./lib.js');
const fs = require('node:fs'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process');
const { io } = require('socket.io-client');

const args = parseArgs(process.argv);
const agentCount = parseInt(args.agents, 10);
const waveCount = parseInt(args.waves, 10);
if (!args.store || !args.sidecar || !args.out || !Number.isInteger(agentCount) || !Number.isInteger(waveCount)) {
  console.error('usage: --store <greyline-tier.json> --sidecar <sidecar.json> --agents N --waves W --out <dir>');
  process.exit(2);
}

const sidecar = JSON.parse(fs.readFileSync(args.sidecar, 'utf8'));
if (agentCount > sidecar.agents.length) {
  console.error(`--agents ${agentCount} exceeds sidecar's ${sidecar.agents.length} generated agents`);
  process.exit(2);
}

const outDir = path.resolve(args.out);
fs.mkdirSync(outDir, { recursive: true });
const workStore = path.join(outDir, `bench-sockets-work-${sidecar.tier}.json`);
assertInsideDir(workStore, outDir);
fs.copyFileSync(args.store, workStore);

// Find a free TCP port for the child server to bind to. There's a narrow
// window between closing this probe socket and the child binding the same
// port (bench-only technique, not production code) — acceptable for a local
// perf harness run interactively/in CI, not a concurrency-safe primitive.
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function waitForListening(child, port) {
  return new Promise((resolve, reject) => {
    let out = '';
    let settled = false;
    // Single settle path: clears the timer AND detaches the stdout listener on
    // every outcome (success, early-exit, timeout) so no dangling timer/listener
    // keeps the bench process alive after the promise resolves or rejects.
    const settle = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.off('data', onData);
      fn(arg);
    };
    const timer = setTimeout(() => {
      settle(reject, new Error('timed out waiting for server to start listening'));
    }, 20000);
    const onData = (buf) => {
      out += buf.toString();
      if (out.includes(`:${port}`) && out.toLowerCase().includes('running')) {
        settle(resolve);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (buf) => { process.stderr.write(`[server] ${buf}`); });
    child.once('exit', (code) => {
      settle(reject, new Error(`server child exited early (code ${code}) before listening`));
    });
  });
}

async function httpLogin(baseUrl, email, password) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (res.status !== 200) {
    throw new Error(`bench login failed: status=${res.status} body=${await res.text()}`);
  }
  const setCookie = res.headers.get('set-cookie') || res.headers.getSetCookie?.()?.[0];
  if (!setCookie) throw new Error('bench login: no set-cookie header returned');
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const sid = raw.split(';')[0]; // "sid=<value>"
  return sid;
}

function connectSocket(url, opts) {
  return new Promise((resolve, reject) => {
    const socket = io(url, { ...opts, reconnection: false, forceNew: true, timeout: 10000 });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => reject(new Error(`socket connect_error: ${err.message}`)));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Module-scope handles so an EXTERNAL termination (smoke-test timeout sending
// a signal, operator Ctrl+C) can never orphan the spawned `node index.js`
// holding its port — main()'s `finally` only runs if main gets to unwind.
let child = null;
let sockets = [];
function cleanupAndExit() {
  for (const socket of sockets) { try { socket.close(); } catch {} }
  if (child) { try { child.kill(); } catch {} }
  process.exit(1);
}
process.on('SIGINT', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);

async function main() {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  child = spawn(process.execPath, ['index.js'], {
    cwd: path.resolve(__dirname, '../../'),
    env: {
      ...process.env,
      DB_FILE: workStore,
      DB_KEY: sidecar.dbKey,
      NODE_ENV: 'development',       // keep the heartbeat/socket path fully realistic
                                      // (NODE_ENV='test' skips the loginLimiter and other
                                      // test-only shortcuts we don't want to rely on here);
                                      // PSR_AUDIT_KEYS stays unset so anchoring/PSR verify
                                      // is inert regardless of NODE_ENV (see auditAnchor.js
                                      // isConfigured()).
      ENFORCE_ADMIN_MFA: 'false',
      AGENT_KEY: 'a'.repeat(64),     // throwaway 64-hex dummy; required at boot, not
                                      // exercised by the agent-socket auth path (that
                                      // checks per-agent tokens via db.getAgentTokenByHash).
      PORT: String(port),
      BIND_HOST: '127.0.0.1',
      DOTENV_CONFIG_QUIET: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForListening(child, port);

    const sid = await httpLogin(baseUrl, sidecar.adminEmail, sidecar.adminPassword);

    const dashboardRx = { messages: 0, bytes: 0 };
    const dashboardSocket = await connectSocket(baseUrl, {
      query: { type: 'dashboard' },
      extraHeaders: { Cookie: sid },
      transports: ['websocket'],
    });
    sockets.push(dashboardSocket);
    dashboardSocket.onAny((_ev, ...eventArgs) => {
      dashboardRx.messages += 1;
      dashboardRx.bytes += Buffer.byteLength(JSON.stringify(eventArgs));
    });

    const agentSockets = [];
    for (let i = 0; i < agentCount; i++) {
      const { clientId, token } = sidecar.agents[i];
      const socket = await connectSocket(baseUrl, {
        query: { type: 'agent', clientId, clientName: clientId },
        auth: { token },
        transports: ['websocket'],
      });
      sockets.push(socket);
      agentSockets.push({ socket, clientId });
    }

    // Let the connect-time chatter (client_list, config_update, etc.) settle
    // before starting the timed emit window, so it doesn't get counted as
    // wave fan-out.
    await sleep(500);
    dashboardRx.messages = 0;
    dashboardRx.bytes = 0;

    const emitStart = process.hrtime.bigint();
    for (let w = 0; w < waveCount; w++) {
      for (const { socket } of agentSockets) {
        // Real agent payload shape: client-agent/health_monitor.py builds
        // {cpu, ram, disk, uptime, loadRatio, swapPercent} and agent.py emits
        // it verbatim as `health_report`.
        socket.emit('health_report', {
          cpu: +(Math.random() * 100).toFixed(1),
          ram: +(Math.random() * 100).toFixed(1),
          disk: +(50 + Math.random() * 40).toFixed(1),
          uptime: 86400 + Math.floor(Math.random() * 86400),
          loadRatio: +(Math.random() * 3).toFixed(2),
          swapPercent: +(Math.random() * 30).toFixed(1),
        });
      }
      if (w < waveCount - 1) await sleep(1000);
    }
    const emitElapsedSec = Number(process.hrtime.bigint() - emitStart) / 1e9;

    // Settle window: let the last wave's fan-out (health_update to the
    // dashboard, config_update reconciliation, etc.) arrive before snapshotting.
    await sleep(1000);

    // NOTE: this is the bench's OFFERED LOAD (dominated by the bench's own
    // ~1s inter-wave sleeps), NOT a server-capacity measurement — hence
    // "emitCadence", not "serverIngest".
    const totalReports = agentCount * waveCount;
    const reportsPerSec = totalReports / emitElapsedSec;

    const report = {
      tier: sidecar.tier,
      generatedAt: new Date().toISOString(),
      agents: agentCount,
      waves: waveCount,
      dashboardRx: {
        messages: dashboardRx.messages,
        bytes: dashboardRx.bytes,
        perWave: {
          messages: dashboardRx.messages / waveCount,
          bytes: dashboardRx.bytes / waveCount,
        },
      },
      emitCadence: { reportsPerSec },
    };

    const jsonPath = path.join(outDir, `bench-sockets-${sidecar.tier}.json`);
    const mdPath = path.join(outDir, `bench-sockets-${sidecar.tier}.md`);
    assertInsideDir(jsonPath, outDir);
    assertInsideDir(mdPath, outDir);
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
    fs.writeFileSync(mdPath, renderMarkdown(report));

    console.log(`wrote ${jsonPath}`);
    console.log(`wrote ${mdPath}`);
  } finally {
    for (const socket of sockets) { try { socket.close(); } catch {} }
    child.kill();
  }
}

function renderMarkdown(r) {
  return `# Socket fan-out bench — ${r.tier} tier

Generated: ${r.generatedAt}

## Setup

- agents: ${r.agents}
- waves: ${r.waves}

## dashboardRx (timed window: after connect-settle, one \`health_report\` emitted per agent per wave)

| messages | bytes | messages/wave | bytes/wave |
|---|---|---|---|
| ${r.dashboardRx.messages} | ${r.dashboardRx.bytes} | ${r.dashboardRx.perWave.messages.toFixed(2)} | ${r.dashboardRx.perWave.bytes.toFixed(2)} |

## emitCadence

${r.emitCadence.reportsPerSec.toFixed(2)} health_report/sec (agents * waves / emit-window elapsed)

This is the bench's self-imposed offered load (dominated by its ~1s inter-wave sleeps), NOT a server-capacity measurement.
`;
}

main().catch((e) => { console.error(e); process.exit(1); });
