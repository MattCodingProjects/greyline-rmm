require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const cookie = require('cookie');
const rateLimit = require('express-rate-limit');
const db = require('./db');
const email = require('./email');
const { fireAlertWebhook } = require('./fixitWebhook.js');
const { fireServerSignalWebhook } = require('./psrWebhook.js');
const { getSession } = require('./auth.js');
const { mfaEnrollmentRequired } = require('./middleware/requireMfaEnrollment.js');
const { getBackupSecrets } = require('./backupSecrets.js');
const { resolveHalt } = require('./dispatchHalt.js');
const { currentPublicKeys, currentChatbotKeys } = require('./provenance.js');
const socketEmit = require('./socketEmit.js');
const alertPolicy = require('./data/alertPolicy');
const { recordSignal } = require('./security/soc/correlate.js');
const { reassemble, ingestAgentScan, isChunk } = require('./security/scanIngest.js');

// DB encryption key (DB_KEY, or legacy API_KEY for backwards compat) and AGENT_KEY are required.
const AGENT_KEY = process.env.AGENT_KEY;
const DASHBOARD_ORIGIN = process.env.DASHBOARD_ORIGIN || 'http://localhost:5173';

if (!process.env.DB_KEY && !process.env.API_KEY) {
  console.error('DB_KEY (or legacy API_KEY) is required for at-rest encryption');
  process.exit(1);
}
if (!AGENT_KEY) {
  console.error('AGENT_KEY is required');
  process.exit(1);
}

// Refuse to boot on a weak/unset DB_KEY (unset or a shipped placeholder). Booting
// would encrypt greyline.json at rest with a publicly-known key — ~zero
// confidentiality. This is the code backstop for the operational key rotation.
// Opt out for local dev with a throwaway DB via GREYLINE_ALLOW_WEAK_DB_KEY=1.
if (process.env.NODE_ENV !== 'test' && process.env.GREYLINE_ALLOW_WEAK_DB_KEY !== '1'
    && db.getKeyStrengthError) {
  const keyErr = db.getKeyStrengthError();
  if (keyErr) {
    console.error(`[DB] Refusing to start: ${keyErr}. Set a strong DB_KEY (openssl rand -hex 32), ` +
      'or GREYLINE_ALLOW_WEAK_DB_KEY=1 to override for local development.');
    process.exit(1);
  }
}

// Refuse to boot if an existing, non-empty greyline.json could not be decrypted/
// parsed with the current DB_KEY (or is unreadable). db.js falls back to an empty
// store on load failure, so starting would let the next save() overwrite real
// data with an EMPTY database. This turns a silent wipe into a loud refusal.
// Opt out for a deliberate reset; inert under tests (which use fresh temp DBs).
if (process.env.NODE_ENV !== 'test' && db.hasLoadFailed && db.hasLoadFailed()
    && process.env.GREYLINE_ALLOW_DB_RESET !== '1') {
  console.error('[DB] Refusing to start: greyline.json exists but could not be decrypted/parsed with the current DB_KEY (or is unreadable). ' +
    'Starting now would OVERWRITE it with an empty database. Verify DB_KEY and file ownership, or set GREYLINE_ALLOW_DB_RESET=1 to intentionally start fresh.');
  process.exit(1);
}

const app = express();
// Behind exactly one reverse proxy (Caddy) in production, so trust a single hop.
// This makes req.ip the real client address, so the rate limiters key per-client
// instead of collapsing onto the proxy's loopback address.
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: DASHBOARD_ORIGIN, methods: ['GET', 'POST'], credentials: true },
  // Handshake/flood hardening. connectTimeout tightened from the 45s default so a
  // client can't hold a half-open handshake as long. maxHttpBufferSize kept at 1MB
  // (the default, made explicit) — large enough for a full list_installed_apps /
  // list_processes action_result, small enough to reject oversized frames.
  connectTimeout: 20_000,
  maxHttpBufferSize: 1_000_000,
});
require('./security/soc/emit.js').setIo(io);

app.use(require('./middleware/securityHeaders.js'));
app.use(cors({ origin: DASHBOARD_ORIGIN, credentials: true }));
// Security scan reports are much larger than the default 10kb body cap; parse them at 2mb.
app.use('/api/security/scans', express.json({ limit: '2mb' }));
// Email-provider ingest batches (M365 Defender exports etc.) are likewise larger than 10kb.
app.use('/api/security/email/ingest', express.json({ limit: '2mb' }));
// EDR ingest batches (Defender alert exports etc.) are likewise larger than 10kb.
app.use('/api/security/edr/ingest', express.json({ limit: '2mb' }));
// IR templates/runbooks (narrative drafts, multi-phase step lists) can exceed 10kb.
app.use('/api/security/ir', express.json({ limit: '128kb' }));
// Training modules/packs (rich section bodies, personalisation drafts) can exceed 10kb.
app.use('/api/security/training', express.json({ limit: '128kb' }));
app.use(express.json({ limit: '10kb' }));
app.use(require('cookie-parser')());

// Rate limiting — applied before auth so even bad requests are throttled
const readLimiter = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false });
const writeLimiter = rateLimit({ windowMs: 60_000, max: 30, standardHeaders: true, legacyHeaders: false });
const _onboardMax = parseInt(process.env.ONBOARD_RATE_LIMIT, 10);
const onboardLimiter = rateLimit({ windowMs: 60_000, max: Number.isInteger(_onboardMax) && _onboardMax > 0 ? _onboardMax : 10, standardHeaders: true, legacyHeaders: false });
// Credential endpoints get a much tighter cap to blunt password/MFA brute-force.
// Prefix-matches both /api/auth/login and /api/auth/login/mfa.
const loginLimiter = rateLimit({
  windowMs: 60_000, max: 10, standardHeaders: true, legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
});
app.use('/api', readLimiter);
app.use('/api/auth/login', loginLimiter);
app.use('/api/clients', writeLimiter);   // PATCH, DELETE
app.use('/api/alerts', writeLimiter);    // PATCH /resolve, DELETE
// writeLimiter intentionally spans the read routes (status/list) here too — the whole
// provisioning surface is low-frequency. At larger fleet scale, --all-missing backfilling
// >29 companies within 60s could hit the 30/min cap; raise or per-route split then.
app.use('/api/orchestrator-tokens', writeLimiter);  // sensitive mint/revoke — self-authed router

const requireAuth = require('./middleware/requireAuth.js');

// Public routes: /api/auth/*, /api/agents/enroll
app.use('/api/auth', require('./routes/auth.js'));
app.use('/api/agents/onboard', onboardLimiter);
app.use('/api/agents', require('./routes/agents.js'));

// Self-authed (dedicated PROVISION_API_KEY bearer or admin session) — mounted
// before global requireAuth so a CLI bearer works and the device/orchestrator
// bearer (scoped to /api/actions) can never reach it.
app.use('/api/orchestrator-tokens', require('./routes/orchestratorTokens.js'));

// PSR delivers the signed backup repo descriptor here at R2 provisioning (self-authed
// by BACKUP_DESCRIPTOR_API_KEY bearer or an admin session). Stored opaquely; the agent
// verifies it against its baked PSR key. Mounted before the global requireAuth.
app.use('/api/backup-descriptors', writeLimiter);
app.use('/api/backup-descriptors', require('./routes/backupDescriptors.js'));

// Everything else under /api requires auth
app.use('/api', requireAuth);
// MFA is now enforced per-route via each router's requireScope policy
// (mfa:'required'), not a global mount — see middleware/routePolicy.js.

// Make io available in route handlers via req.io
app.use((req, _res, next) => { req.io = io; next(); });

app.use('/api/clients', require('./routes/clients'));
app.use('/api/metrics', require('./routes/metrics'));
app.use('/api/alerts', require('./routes/alerts'));
app.use('/api/companies', require('./routes/companies'));
app.use('/api/decommissions', require('./routes/decommissions.js'));
const actionsRoute = require('./routes/actions');
app.use('/api/actions', actionsRoute);
app.use('/api/bot', require('./routes/bot.js'));
app.use('/api/installed-apps', require('./routes/installedApps.js'));
app.use('/api', require('./routes/safety.js'));
app.use('/api/enrollment-codes', require('./routes/enrollmentCodes.js'));
app.use('/api/security', require('./routes/security'));
app.use('/api/security/email', require('./routes/emailSecurity'));
app.use('/api/security/edr', require('./routes/edr'));
app.use('/api/security/ir', require('./routes/ir'));
app.use('/api/security/training', require('./routes/training.js'));
app.use('/api/security/compliance', require('./routes/compliance'));
app.use('/api/security/incidents', require('./routes/incidents.js'));
app.use('/api/security/scanning', require('./routes/scanning.js'));

// Every route must declare a requireScope policy (fail-closed authorization).
// All routers are migrated (Tasks 1–7); a forgotten policy on a new or edited
// route is now a boot failure in every environment, including test.
const { assertAllRoutesPolicied } = require('./middleware/routePolicy.js');
try {
  assertAllRoutesPolicied(app);
} catch (e) {
  console.error('[authz] ' + e.message);
  process.exit(1);
}

// Scoped dashboard fan-out (see socketEmit.js). Thin wrappers bind the shared
// helpers to this server's io instance so the socket-handler call sites below
// read cleanly; the REST routes call the same helpers via req.io.
const emitForClient = (event, clientId, payload) => socketEmit.emitForClient(io, event, clientId, payload);
const broadcastClientList = () => socketEmit.broadcastClientList(io);

// Build the config an agent should currently hold: company thresholds (when the
// device is assigned) + its authoritative serverProfile (object, or null when
// not flagged). serverProfile is ALWAYS included so a (re)connecting agent is
// told its true state — an agent caches its profile in memory across socket
// reconnects, so a flag cleared while it was offline must be actively undone,
// not merely omitted. Single source of truth for the connect-time push and the
// heartbeat reconciliation below.
function buildAgentConfig(clientId) {
  const client = db.getClient(clientId);
  const cfg = {};
  if (client && client.companyId) cfg.thresholds = db.getMergedThresholds(client.companyId);
  cfg.serverProfile = client?.serverProfile ?? null;
  cfg.backupProfile = client?.backupProfile ?? null;
  // C1: relay the PSR-signed backup repo descriptor verbatim (opaque {descriptor,sig}).
  // The monitor never signs/verifies it; the agent verifies it against its baked key.
  cfg.backupRepoDescriptor = client?.backupRepoDescriptor ?? null;
  cfg.ransomwareProfile = client?.ransomwareProfile ?? null;
  cfg.autoIRProfile = client?.autoIRProfile ?? null;
  // Always present (same reconnect-safety rationale as serverProfile above):
  // an unassigned client gets the same disabled-by-default shape db.getScanProfile
  // itself returns for a company with no stored profile, so a scan-capable agent
  // that later gains a company doesn't need special-casing on the agent side.
  cfg.scanProfile = client?.companyId
    ? db.getScanProfile(client.companyId)
    : { enabled: false, approvedRanges: [], schedule: { cadence: 'off', hour: 2 }, intensity: 'light' };
  cfg.provenanceKeys = currentPublicKeys();
  cfg.chatbotKeys = currentChatbotKeys();
  cfg.operatorKeys = db.getAllOperatorKeys();
  cfg.operatorEnforce = Boolean(client?.operatorEnforce);
  return cfg;
}

// Attach per-client backup credentials to an agent config payload, but ONLY when
// backup is enabled. Credentials are never part of buildAgentConfig/the fingerprint
// — they ride the targeted emit so a creds rotation never churns the reconcile.
function withBackupCredentials(clientId, cfg) {
  if (cfg.backupProfile?.enabled) {
    const creds = getBackupSecrets(clientId);
    if (creds) return { ...cfg, backupCredentials: creds };
  }
  return cfg;
}

// Stable fingerprint of a desired-config object, used to detect divergence
// between what an agent last received and what it should hold now.
// Relies on buildAgentConfig constructing keys in a fixed order (thresholds,
// then serverProfile) and getMergedThresholds spreading a stable literal — V8
// preserves string-key insertion order, so the same logical config always
// stringifies identically. Keep that construction order stable if extending.
function configFingerprint(cfg) {
  return JSON.stringify(cfg);
}

io.use((socket, next) => {
  const type = socket.handshake.query?.type;
  if (type === 'agent') {
    const clientId = socket.handshake.query?.clientId;
    const token = socket.handshake.auth?.token;
    // Decommissioned devices are permanently rejected — same generic error as
    // bad auth so a banned agent can't distinguish itself from a bad token.
    if (clientId && db.getTombstoneForClient(clientId)) {
      return next(new Error('agent auth failed'));
    }

    if (clientId && typeof token === 'string' && token.length === 64) {
      const { hashAgentToken } = require('./auth.js');
      const rec = db.getAgentTokenByHash(hashAgentToken(token));
      if (rec && rec.clientId === clientId) {
        db.touchAgentToken(rec.id);
        socket.agentTokenId = rec.id;
        return next();
      }
    }
    return next(new Error('agent auth failed'));
  }
  if (type === 'dashboard') {
    const cookies = cookie.parse(socket.handshake.headers.cookie || '');
    const session = getSession(cookies.sid);
    const user = session && db.getUserById(session.userId);
    if (!user) return next(new Error('dashboard auth failed'));
    // MFA gate: un-enrolled admin/operator may not receive live fleet data
    // over the socket even though their session cookie is valid. The HTTP
    // /api routes enforce the same rule via requireMfaEnrollment middleware.
    if (mfaEnrollmentRequired(user)) return next(new Error('mfa_enrollment_required'));
    socket.user = user;
    return next();
  }
  next(new Error('unknown client type'));
});

const { rateLimit: rlEvent } = require('./socketRateLimit.js');
// Per-socket caps (per 60s) for agent-emitted events. Set well above any legitimate
// agent rate (heartbeat ~6/min); they exist only to blunt a rogue/compromised socket
// flooding alerts (email-bomb a tenant, evict other tenants from the global alert
// buffer, spam PSR/fixit) — pentest finding A3.
const SOCKET_RL_WINDOW_MS = 60_000;
const SOCKET_RL_MAX = { threat_alert: 30, health_report: 30, action_result: 60, backup_result: 30 };

// Live agent sockets per clientId. A device may briefly hold >1 socket (reconnect
// race) — 'offline' must only be set when the LAST socket leaves, so a transient or
// rogue second socket's disconnect can't pin a still-connected device offline
// (which would 409 legitimate remote-action dispatch).
const liveAgentSockets = new Map(); // clientId -> Set<socket.id>

// Per-CLIENT (not per-socket) event rate-limit buckets. Keyed by clientId and held
// in this module Map so a rogue/compromised agent can't reset its own limits by
// reconnecting — a fresh socket for the same clientId shares the same buckets, and
// the fixed-window counters keep counting across the churn. Entries are pruned when
// a client's last socket leaves and all its windows have elapsed, and swept in the
// reaper (below) to catch a flooder that vanishes mid-window.
const agentEventBuckets = new Map(); // clientId -> { [event]: {count, reset} }
function bucketsExpired(b, now) {
  return Object.values(b).every((w) => now > w.reset);
}

// In-flight scan_result chunk assembly, keyed by clientId (one scan at a
// time per agent). Module-scope so a mid-scan reconnect doesn't lose partial
// chunks already received on a prior socket for the same client.
const scanChunkBuffers = new Map();

// Bounds on in-flight chunk assembly so a single agent (malicious or buggy)
// can't grow scanChunkBuffers without limit and exhaust process memory.
// SCAN_MAX_CHUNKS caps chunk count; SCAN_MAX_BYTES caps cumulative base64
// size of the buffered chunks — the COMPRESSED input (8 MB is comfortably
// above any real scan payload — the audit-tool JSON gzips small even for large
// fleets). The DECOMPRESSED output is capped separately inside reassemble()
// (SCAN_MAX_DECOMPRESSED_BYTES) so a gzip bomb cannot inflate past that bound.
const SCAN_MAX_CHUNKS = 512;
const SCAN_MAX_BYTES = 8 * 1024 * 1024;

io.on('connection', (socket) => {
  const { type, clientId, clientName } = socket.handshake.query;

  if (type === 'agent' && clientId) {
    const ip = socket.handshake.address;
    const now = Date.now();

    db.upsertClient({ id: clientId, name: clientName || clientId, ip, last_seen: now, status: 'online' });
    // Restart the staleness clock on this client's open server alerts: the
    // reaper skips offline clients, so a reconnecting device must get a full
    // window to refire/resolve before the reaper may phantom-resolve them.
    db.touchServerAlertsForClient(clientId, now);
    broadcastClientList();
    console.log(`[+] Agent connected: ${clientName || clientId}`);

    socket.join(`agent:${clientId}`);
    if (!liveAgentSockets.has(clientId)) liveAgentSockets.set(clientId, new Set());
    liveAgentSockets.get(clientId).add(socket.id);
    // Per-client (not per-socket) buckets: reconnecting must not reset the limits.
    if (!agentEventBuckets.has(clientId)) agentEventBuckets.set(clientId, {});
    socket.data._rl = agentEventBuckets.get(clientId);

    // Auto-dispatch installed-apps inventory on first connect (if none collected yet).
    // One-shot per client: gated on BOTH a stored snapshot AND any prior
    // list_installed_apps action. The action check latches even when the agent
    // persistently errors (no snapshot is ever saved), so a crash-looping or
    // unsupported agent can't re-dispatch on every reconnect. Manual re-scan
    // from the dashboard is a separate, ungated POST and still works.
    const alreadyDispatched = db.getRecentActions({ clientId, type: 'list_installed_apps', limit: 1 }).length > 0;
    // Respect the dispatch kill-switch. list_installed_apps is read-only, so DB-scoped
    // halts exempt it; only the env backstop (GREYLINE_DISPATCH_HALT) blocks it here.
    const autoHalt = resolveHalt(db.getClient(clientId), 'list_installed_apps');
    if (!db.getInstalledApps(clientId) && !alreadyDispatched && !autoHalt.halted) {
      try {
        const actionId = crypto.randomUUID();
        db.insertAction({
          id: actionId, clientId, type: 'list_installed_apps', payload: {},
          dispatchedAt: Date.now(), dispatchedBy: 'auto', status: 'pending',
        });
        io.to(`agent:${clientId}`).emit('remote_action', { actionId, type: 'list_installed_apps', payload: {} });
      } catch (e) {
        console.warn('[auto-dispatch] list_installed_apps failed for', clientId, e.message);
      }
    }

    // Push config to the agent on connect: company thresholds + authoritative
    // serverProfile (always present, so a reconnecting agent's stale in-memory
    // profile is corrected). Stamp the socket so the heartbeat reconciler can
    // detect later divergence. Credentials ride the targeted emit but are EXCLUDED
    // from the fingerprint so creds rotation never churns the reconcile.
    const agentConfig = buildAgentConfig(clientId);
    socket.emit('config_update', socket.agentTokenId ? withBackupCredentials(clientId, agentConfig) : agentConfig);
    socket.data.cfgFingerprint = configFingerprint(agentConfig);

    socket.on('action_result', (data) => {
      if (rlEvent(socket.data._rl, 'action_result', Date.now(), SOCKET_RL_MAX.action_result, SOCKET_RL_WINDOW_MS)) return;
      // Ownership: an agent socket may only report results for actions dispatched
      // to its own clientId. Prevents a compromised/forged agent from poisoning
      // another device's action history or installed-apps inventory.
      const accepted = actionsRoute.handleResult(data, clientId);
      if (accepted) emitForClient('action_result', clientId, { ...data, clientId });
    });

    socket.on('health_report', (data) => {
      if (rlEvent(socket.data._rl, 'health_report', Date.now(), SOCKET_RL_MAX.health_report, SOCKET_RL_WINDOW_MS)) return;
      const ts = Date.now();
      db.recordHeartbeat(clientId, { ...data, timestamp: ts });
      emitForClient('health_update', clientId, { clientId, ...data, timestamp: ts });

      // Config reconciliation. The PATCH-time config_update emit is
      // fire-and-forget and is lost if the socket was flapping when it fired.
      // Re-push idempotently whenever the desired config has diverged from what
      // this socket last received, so a missed serverProfile/thresholds change
      // self-heals within one heartbeat instead of waiting for a full reconnect.
      const cfg = buildAgentConfig(clientId);
      const fp = configFingerprint(cfg);
      if (fp !== socket.data.cfgFingerprint) {
        socket.emit('config_update', socket.agentTokenId ? withBackupCredentials(clientId, cfg) : cfg);
        socket.data.cfgFingerprint = fp;
      }
    });

    socket.on('threat_alert', (data) => {
      if (rlEvent(socket.data._rl, 'threat_alert', Date.now(), SOCKET_RL_MAX.threat_alert, SOCKET_RL_WINDOW_MS)) return;
      const ts = Date.now();
      const client = db.getClient(clientId);

      if (db.PSR_CATEGORIES.has(data.category)) {
        // Plausibility gate: a 'server'-category signal (service_down, disk_low,
        // apppool_stopped, iis_wedged, reboot) is only ever emitted by the
        // server-health monitor, which runs solely on server-flagged devices. A
        // 'server' alert from a device without serverProfile.isServer is forged or
        // buggy — drop it so it can't drive PSR server-remediation (host isolation,
        // service restart) against a device that isn't a server. (Ransomware is
        // default-on for every agent, so it is not gated here.)
        if (data.category === 'server' && !client?.serverProfile?.isServer) {
          console.warn(`[security] dropped server-category threat_alert from non-server device ${clientId} kind=${data.kind}`);
          return;
        }
        // PSR-routed signals (server-health + ransomware) go to PSR (the
        // brain); fixit keeps end-user-device alerts. Forward BEFORE store
        // bookkeeping so a dropped row never blocks the brain.
        fireServerSignalWebhook({ ...data, timestamp: ts }, client)
          .catch((e) => console.warn('[psr-webhook] unhandled:', e?.message));

        if (data.status === 'resolved') {
          // Resolved pass-through: close the matching open row, insert nothing.
          const resolved = db.resolveServerAlert(clientId, data.kind, data.service);
          if (resolved) emitForClient('alert_updated', resolved.client_id, resolved);
          return;
        }
        // Refire of a still-open signal → webhook only, no duplicate row, but
        // stamp last_firing_at so the staleness reaper knows it's still alive.
        const existing = db.findOpenServerAlert(clientId, data.kind, data.service);
        if (existing) { db.touchServerAlert(existing.id, ts); return; }

        // Server-authoritative fields go AFTER the spread so a compromised agent
        // can't forge client_id / timestamp by including them in the payload.
        const alert = db.insertAlert({ ...data, client_id: clientId, timestamp: ts, last_firing_at: ts });
        emitForClient('new_alert', clientId, { ...alert, clientId, clientName: client?.name });
        recordSignal({ kind: 'endpoint_alert', record: alert, db });
        console.log(`[!] ${client?.name}: [${data.severity}] ${data.kind} (${data.category})`);
        email.notifyIfNeeded(alert, client);
        return;
      }

      // Per-type policy (server/data/alertPolicy.js):
      //   event  → dedup by (client, type, detail): a NEW occurrence (new
      //            timestamp/PID in detail) always inserts + notifies, even
      //            while an older alert is open; identical re-fires (agent
      //            restart replay) are dropped. Capped per day so a
      //            boot-looping machine can't storm (the ×90 case).
      //   remind/once → one alert per issue while unresolved (2026-07-08
      //            behavior); remind types additionally get a daily reminder
      //            email via remindOpenDeviceAlerts().
      const policy = alertPolicy.policyFor(data.type);
      if (policy === 'event') {
        if (db.findOpenDeviceAlertByDetail(clientId, data.type, data.detail)) return;
        if (db.countRecentDeviceAlerts(clientId, data.type, ts - ALERT_EVENT_WINDOW_MS) >= ALERT_EVENT_MAX_PER_DAY) {
          console.log(`[!] ${client?.name}: ${data.type} daily cap (${ALERT_EVENT_MAX_PER_DAY}) hit — dropping`);
          return;
        }
      } else if (db.findOpenDeviceAlert(clientId, data.type)) {
        return;
      }
      const alert = db.insertAlert({ ...data, client_id: clientId, timestamp: ts, last_notified_at: ts });
      emitForClient('new_alert', clientId, { ...alert, clientId, clientName: client?.name });
      recordSignal({ kind: 'endpoint_alert', record: alert, db });
      console.log(`[!] ${client?.name}: [${data.severity}] ${data.type}`);
      email.notifyIfNeeded(alert, client, policy === 'event' ? { bypassCooldown: true } : {});
      fireAlertWebhook(alert, client).catch((e) => console.warn('[fixit-webhook] unhandled:', e?.message));
    });

    socket.on('backup_result', (data) => {
      if (rlEvent(socket.data._rl, 'backup_result', Date.now(), SOCKET_RL_MAX.backup_result, SOCKET_RL_WINDOW_MS)) return;
      const result = data || {};
      db.recordBackupResult(clientId, result);
      broadcastClientList();
      if (result.status === 'ok') {
        for (const k of ['backup_failed', 'backup_integrity_failed', 'backup_stale']) {
          const resolved = db.resolveServerAlert(clientId, k, null);
          if (resolved) {
            emitForClient('alert_updated', resolved.client_id, resolved);
            const client = db.getClient(clientId);
            fireServerSignalWebhook(
              { severity: resolved.severity, kind: k, service: null,
                detail: 'Auto-resolved: backup succeeded.', status: 'resolved', timestamp: Date.now() },
              client,
            ).catch((e) => console.warn('[psr-webhook] backup-resolved:', e?.message));
          }
        }
        return;
      }
      const kind = result.status === 'integrity_failed' ? 'backup_integrity_failed' : 'backup_failed';
      // No touchServerAlert here: backup_* kinds are excluded from the staleness
      // sweep (db.sweepStaleServerAlerts), so they never phantom-resolve and don't
      // need last_firing_at refreshed. Resolution is explicit (success or disable).
      if (db.findOpenServerAlert(clientId, kind, null)) return; // dedup
      const client = db.getClient(clientId);
      const ts = Date.now();
      const alert = db.insertAlert({ client_id: clientId, timestamp: ts, category: 'server', kind, severity: 'CRITICAL', detail: result.error || kind, last_firing_at: ts });
      emitForClient('new_alert', clientId, { ...alert, clientId, clientName: client?.name });
      recordSignal({ kind: 'endpoint_alert', record: alert, db });
      fireServerSignalWebhook({ category: 'server', kind, severity: 'CRITICAL', detail: result.error || kind, timestamp: ts }, client)
        .catch((e) => console.warn('[psr-webhook] backup:', e?.message));
    });

    socket.on('scan_discovery', (data) => {
      try {
        db.setDiscoveredSubnets(clientId, (data && data.subnets) || []);
      } catch (e) {
        console.warn('[scan] scan_discovery failed for', clientId, e?.message);
      }
    });

    // Chunked payloads accumulate per-clientId (one in-flight scan assembly
    // per agent at a time — matches an agent running scans sequentially). A
    // single-message payload (not `{seq,total,gz}`-shaped) ingests directly.
    socket.on('scan_result', async (data) => {
      try {
        // Ignore anything that isn't a plain object outright (e.g. a string,
        // number, or null) — never hand it to reassemble/ingest.
        if (!data || typeof data !== 'object') {
          console.warn('[scan] ignoring non-object scan_result payload from', clientId);
          return;
        }

        // Agent-side scan failure (scope refusal or engine error): the agent
        // sends a plain {status:'error', detail, target} object instead of a
        // chunk when run_scoped_scan didn't return 'ok'. Surface it directly
        // as last-scan status (spec §5: "last scan failed: <reason>") --
        // never hand this shape to reassemble/ingest.
        if (!isChunk(data) && data.status === 'error') {
          const client = db.getClient(clientId);
          if (client?.companyId) {
            db.setLastScanStatus(client.companyId, { clientId, status: 'error', detail: data.detail, at: Date.now() });
          }
          return;
        }

        let payload;
        if (isChunk(data)) {
          if (data.total > SCAN_MAX_CHUNKS) {
            console.warn('[scan] rejecting chunk with total', data.total, '> max', SCAN_MAX_CHUNKS, 'for', clientId);
            const client = db.getClient(clientId);
            if (client?.companyId) {
              db.setLastScanStatus(client.companyId, { clientId, status: 'error', detail: 'scan payload exceeded chunk-count limit', at: Date.now() });
            }
            return;
          }

          const buf = scanChunkBuffers.get(clientId) || [];
          buf.push(data);

          // Cumulative base64 size guard. Checked after the push so we bound
          // the overshoot to at most one chunk (itself capped by
          // maxHttpBufferSize on the socket) rather than growing unbounded.
          const cumulativeBytes = buf.reduce((sum, c) => sum + (typeof c.gz === 'string' ? c.gz.length : 0), 0);
          if (cumulativeBytes > SCAN_MAX_BYTES) {
            scanChunkBuffers.delete(clientId);
            console.warn('[scan] chunk buffer exceeded', SCAN_MAX_BYTES, 'bytes for', clientId, '— dropped');
            const client = db.getClient(clientId);
            if (client?.companyId) {
              db.setLastScanStatus(client.companyId, { clientId, status: 'error', detail: 'scan payload exceeded size limit', at: Date.now() });
            }
            return;
          }

          if (buf.length < data.total) {
            scanChunkBuffers.set(clientId, buf);
            return; // wait for remaining chunks
          }
          scanChunkBuffers.delete(clientId);
          payload = reassemble(buf);
        } else {
          payload = reassemble(data);
        }

        const result = await ingestAgentScan({ payload, clientId, db });
        if (result) {
          emitForClient('scan_ingested', clientId, { clientId, scanId: result.scanId, companyId: result.companyId });
        }
      } catch (e) {
        // A bad payload (malformed base64/gzip/JSON) must never crash the
        // multi-tenant process. ingestAgentScan already handles its own
        // ingest-time errors; this catches failures upstream of it (chunk
        // reassembly) where companyId isn't resolved yet.
        scanChunkBuffers.delete(clientId);
        console.warn('[scan] scan_result handling failed for', clientId, e?.message);
        const client = db.getClient(clientId);
        if (client?.companyId) {
          db.setLastScanStatus(client.companyId, { clientId, status: 'error', detail: e?.message || 'scan_result failed', at: Date.now() });
        }
      }
    });

    socket.on('disconnect', () => {
      const set = liveAgentSockets.get(clientId);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) liveAgentSockets.delete(clientId);
      }
      // Only mark offline when no live socket remains for this clientId.
      if (!set || set.size === 0) {
        db.upsertClient({ id: clientId, status: 'offline' });
        // Drop the client's rate-limit buckets only if every window has elapsed —
        // an active flooder mid-window keeps its counter so a reconnect can't reset it.
        const b = agentEventBuckets.get(clientId);
        if (b && bucketsExpired(b, Date.now())) agentEventBuckets.delete(clientId);
        // Free any in-flight scan chunks — an abandoned/dropped scan must not
        // hold buffered memory forever waiting for chunks that will never
        // arrive. Last-socket only, so a mid-scan reconnect race (old socket
        // disconnecting after the new one attached) can't drop partial chunks.
        scanChunkBuffers.delete(clientId);
      }
      broadcastClientList();
      console.log(`[-] Agent disconnected: ${clientName || clientId}`);
    });

  } else {
    // Dashboard — auth already verified in io.use handshake middleware.
    // Scope the initial snapshot to the devices this operator may see.
    socket.emit('client_list', socketEmit.clientListFor(socket.user));
  }
});

// Staleness reaper: every REAPER_INTERVAL, auto-resolve server alerts that
// stopped re-firing (lost-resolved-signal safety net) and tell PSR.
const SERVER_ALERT_STALE_MS = parseInt(process.env.SERVER_ALERT_STALE_MS || String(75 * 60 * 1000), 10);
const SERVER_ALERT_REAPER_MS = parseInt(process.env.SERVER_ALERT_REAPER_MS || String(15 * 60 * 1000), 10);
const ALERT_REMIND_MS = parseInt(process.env.ALERT_REMIND_MS || String(24 * 60 * 60 * 1000), 10);

// Per-type alert policy (spec 2026-07-12): event-class storm guard.
const ALERT_EVENT_MAX_PER_DAY = parseInt(process.env.ALERT_EVENT_MAX_PER_DAY || '10', 10);
const ALERT_EVENT_WINDOW_MS = 24 * 60 * 60 * 1000;

function reapStaleServerAlerts(nowFn = Date.now) {
  const now = nowFn();
  const stale = db.sweepStaleServerAlerts(now, SERVER_ALERT_STALE_MS);
  // Resolve-then-forward is not atomic: if the process dies between the DB
  // resolve (already persisted by sweepStaleServerAlerts) and the webhook,
  // the monitor row is closed but PSR's stays open until manually cleared —
  // the next tick won't re-find it. Strictly rarer than the lost-resolved
  // case this reaper exists to cover, and the webhook's own 3-retry shrinks it.
  for (const a of stale) {
    emitForClient('alert_updated', a.client_id, a);
    const client = db.getClient(a.client_id);
    fireServerSignalWebhook(
      { severity: a.severity, kind: a.kind, service: a.service, title: a.title,
        detail: 'Auto-resolved: no longer reporting (staleness reaper).',
        status: 'resolved', timestamp: now },
      client,
    ).catch((e) => console.warn('[psr-webhook] reaper unhandled:', e?.message));
  }
  return stale;
}

// Daily reminder for open remind-class device alerts (Firewall/AV/Gatekeeper/
// XProtect — persistent CRITICAL security posture). Email ONLY: no new row,
// no fixit webhook (no repeated auto-triage), no new_alert socket emit.
// Restamps last_notified_at even when the email can't send (no transporter /
// notifications disabled) so a misconfigured SMTP doesn't turn every sweep
// tick into a retry storm once fixed days later.
function remindOpenDeviceAlerts(nowFn = Date.now) {
  const now = nowFn();
  const due = db.getDueReminderAlerts(now, ALERT_REMIND_MS);
  // Fan out ONE reminder per (client,type) — legacy duplicate rows for a single
  // condition must not multiply the daily email. Every due row is still stamped so the
  // duplicates don't re-trigger next tick.
  const emailed = new Set();
  for (const a of due) {
    const key = `${a.client_id} ${a.type}`;
    if (!emailed.has(key)) {
      email.notifyIfNeeded(a, db.getClient(a.client_id), { reminder: true });
      emailed.add(key);
    }
    db.touchAlertNotified(a.id, now);
  }
  return due;
}

// Sweep rate-limit buckets whose windows have all elapsed — covers a flooder that
// disconnected mid-window and never returned (its buckets aren't pruned on
// disconnect). Bounded either way by fleet size; this just keeps it tidy.
function reapExpiredEventBuckets() {
  const now = Date.now();
  for (const [clientId, b] of agentEventBuckets) {
    if (bucketsExpired(b, now)) agentEventBuckets.delete(clientId);
  }
}

function startServerAlertReaper() {
  const t = setInterval(() => {
    reapStaleServerAlerts();
    reapStaleBackups();
    remindOpenDeviceAlerts();
    reapExpiredEventBuckets();
  }, SERVER_ALERT_REAPER_MS);
  t.unref?.();
  return t;
}

// Retention sweep: prune expired cybersec records at boot and daily thereafter
// (see server/security/retention.js). Never-throws so a sweep failure can't stop
// the interval or crash the process.
const RETENTION_SWEEP_MS = parseInt(process.env.RETENTION_SWEEP_MS || String(24 * 60 * 60 * 1000), 10);
function startRetentionSweep() {
  try {
    const c = db.runRetention();
    const total = Object.values(c).reduce((a, b) => a + b, 0);
    if (total > 0) console.log('[retention] boot sweep pruned:', JSON.stringify(c));
  } catch (e) {
    console.error('[retention] boot sweep failed:', e);
  }
  const t = setInterval(() => {
    try { db.runRetention(); } catch (e) { console.error('[retention] sweep failed:', e); }
  }, RETENTION_SWEEP_MS);
  t.unref?.();
  return t;
}

// SP-1 Task 3: backup staleness reaper — opens a backup_stale server alert when
// a device with backup enabled has had no successful backup within schedule + grace.
const BACKUP_STALE_GRACE_MS = 6 * 60 * 60 * 1000;   // 6-hour grace on top of daily schedule
const BACKUP_STALE_WINDOW_MS = 24 * 60 * 60 * 1000;  // "daily" schedule window

function reapStaleBackups(nowFn = Date.now) {
  for (const c of db.getAllClients()) {
    if (!c.backupProfile?.enabled) continue;
    const st = db.getBackupState(c.id);
    const last = st?.lastBackupAt ?? 0;
    if (nowFn() - last <= BACKUP_STALE_WINDOW_MS + BACKUP_STALE_GRACE_MS) continue;
    if (db.findOpenServerAlert(c.id, 'backup_stale', null)) continue;
    const ts = nowFn();
    const alert = db.insertAlert({ client_id: c.id, timestamp: ts, category: 'server', kind: 'backup_stale', severity: 'WARNING', detail: 'no successful backup within schedule + grace', last_firing_at: ts });
    emitForClient('new_alert', c.id, { ...alert, clientId: c.id, clientName: c.name });
    recordSignal({ kind: 'endpoint_alert', record: alert, db });
    fireServerSignalWebhook({ category: 'server', kind: 'backup_stale', severity: 'WARNING', detail: 'backup stale', timestamp: ts }, c)
      .catch(() => {});
  }
}

const PORT = process.env.PORT || 3001;
const HOST = process.env.BIND_HOST || '127.0.0.1';
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Greyline monitoring server running on http://${HOST}:${PORT}`);
  });
  startServerAlertReaper();
  startRetentionSweep();

  // Re-queue SOC incident assessments left 'pending' by a prior restart (M13),
  // so they still reach an AI narrative or 'needs human review' rather than
  // hanging forever. Never blocks boot.
  try {
    const n = require('./security/soc/assess.js').resumePendingAssessments();
    if (n) console.log(`[soc] re-queued ${n} pending incident assessment(s) after restart`);
  } catch (e) { console.warn('[soc] resume pending assessments failed:', e?.message); }

  // Audit-chain anchoring: push signed heads to PSR + verify the chain against
  // PSR's anchors. Inert unless PSR_AUDIT_KEYS is set. Never blocks boot.
  const auditAnchor = require('./auditAnchor.js');
  auditAnchor.start();
  if (process.env.NODE_ENV !== 'test') {
    const runAuditVerify = (when) =>
      require('./auditVerify.js').verifyAuditChainAnchored({ fireAlarm: true })
        .then(r => { if (!r.ok) console.error(`[audit] anchored verify FAILED at ${when}: ${r.reason} (seq ${r.tamperAtSeq}, source ${r.source})`); })
        .catch(e => console.warn(`[audit] ${when} verify error:`, e.message));
    runAuditVerify('boot');
    // Periodic re-verify: a PSR boot-race degrades the boot check to source:'local'
    // with no later re-check. Low-frequency, best-effort, never blocks.
    const vn = parseInt(process.env.AUDIT_VERIFY_INTERVAL_MS, 10);
    const verifyInterval = Number.isFinite(vn) && vn > 0 ? vn : 3600000; // 1h default
    const _verifyTimer = setInterval(() => { runAuditVerify('periodic'); }, verifyInterval);
    if (_verifyTimer.unref) _verifyTimer.unref();
  }
}

module.exports = { app, server, io, reapStaleServerAlerts, reapStaleBackups, remindOpenDeviceAlerts, buildAgentConfig };
