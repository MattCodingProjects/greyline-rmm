/**
 * Simple file-backed in-memory store.
 * Data is encrypted at rest using AES-256-GCM.
 * No native dependencies — uses Node.js built-in crypto.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { REMIND_TYPES } = require('./data/alertPolicy');
const { DEFAULT_IR_TEMPLATES } = require('./security/ir/defaults.js');
const { DEFAULT_TRAINING_MODULES } = require('./security/training/defaults.js');
const { pruneExpired, loadRetentionConfig } = require('./security/retention.js');
const _retentionConfig = loadRetentionConfig();

const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'greyline.json');
const MAX_METRICS_PER_CLIENT = 1000;
const MAX_ALERTS = 5000;
const MAX_ACTIONS = 5000;

// Derive a 32-byte encryption key from DB_KEY. The old API_KEY fallback was
// dropped: silently encrypting the DB with the dashboard secret was a footgun,
// and index.js now refuses to boot on a weak/unset DB_KEY (getKeyStrengthError).
// The `|| ''` keeps require() from throwing when unset (sha256('') is valid) so
// the boot guard can produce a clear message instead of a cryptic stack trace.
const _rawKey = process.env.DB_KEY || '';
const ENCRYPTION_KEY = crypto.createHash('sha256').update(_rawKey).digest();

// Known placeholder secrets shipped in .env.example — never acceptable at rest.
const KNOWN_WEAK_DB_KEYS = new Set([
  'change-me-db-encryption-key',
  'change-me-dashboard-secret',
]);

// Returns a human-readable reason string if DB_KEY is unset/placeholder, else
// null. Read at call time (not load) so index.js can gate boot on it. This is
// the code-side backstop for the operational DB_KEY rotation.
function getKeyStrengthError() {
  const k = (process.env.DB_KEY || '').trim();
  if (!k) return 'DB_KEY is not set';
  if (KNOWN_WEAK_DB_KEYS.has(k)) {
    return 'DB_KEY is a known placeholder value — rotate it to a strong secret (openssl rand -hex 32)';
  }
  return null;
}

function encrypt(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Format: iv(12) + tag(16) + ciphertext — all base64-encoded
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

function decrypt(data) {
  const buf = Buffer.from(data, 'base64');
  const iv = buf.slice(0, 12);
  const tag = buf.slice(12, 28);
  const ciphertext = buf.slice(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  decipher.setAuthTag(tag);
  return decipher.update(ciphertext) + decipher.final('utf8');
}

let store = {
  clients: {},    // { [id]: { id, name, ip, last_seen, status, company, companyId } }
  metrics: {},    // { [clientId]: [ ...up to MAX_METRICS_PER_CLIENT ] }
  alerts: [],     // newest-first, up to MAX_ALERTS
  companies: {},  // { [id]: { id, name, contactName, contactEmail, alertThresholds, notifyEmails, notifySeverities, notifyEnabled, createdAt } }
  users: [],      // [ { id, email, passwordHash, role, companyIds, createdAt } ]
  agentTokens: [], // [ { id, clientId, tokenHash, createdAt, revokedAt, lastSeenAt } ]
  orchestratorTokens: [], // [ { id, companyId, label, tokenHash, createdAt, revokedAt, lastSeenAt } ]
  enrollmentCodes: [], // [ { id, codeHash, companyId, companyName, label, maxUses, usedCount, expiresAt, createdBy, createdAt, lastUsedAt, revoked } ]
  actions: [],    // newest-first, up to MAX_ACTIONS — [ { id, clientId, type, payload, dispatchedAt, dispatchedBy, status, stdout, stderr, exitCode, completedAt } ]
  installedApps: {}, // { [clientId]: { apps: [...], collectedAt: <ms> } }
  decommissioned: [], // [ { id, kind, clientId?, companyId?, companyName?, psrTenantId?, displayName, decommissionedAt, decommissionedBy, warnings? } ]
  dispatchHalt: { fleet: { halted: false, by: null, at: null, reason: null }, companies: {}, clients: {} },
  auditChain: [],
  auditAnchors: [],
  securityScans: [],     // [ { id, companyId, company, source, toolVersion, scannedAt, riskScore, riskLevel, deviceCount, rawSummary, newCount, resolvedCount, createdAt } ]
  securityFindings: [],  // [ { id, scanId, companyId, fingerprint, severity, category, deviceIp, title, message, recommendation, cveId, cvss, status, isNew, firstSeenAt, lastSeenAt, triageAction, triageReason, triageConfidence, triageModel, createdAt } ]
  emailThreatEvents: [], // [ { id, companyId, externalId, type, severity, sender, recipient, subject, action, detectedAt, provider, triageClass, triageReason, triageConfidence, triageModel, reviewed, createdAt } ]
  edrAlertEvents: [], // [ { id, companyId, externalId, title, category, severity, vendorSeverity, status, deviceName, deviceIp, user, detectedAt, provider, triageClass, triageReason, triageConfidence, triageModel, reviewed, createdAt } ]
  complianceAttestations: [], // [ { companyId, backupsTested, encryptionAtRest, mfaEnforced, awarenessTraining, notes, attestedBy, attestedAt } ]
  incidents: [], // [ { id, companyId, status, severity, title, signalRefs, correlationKeys, firstSignalAt, lastSignalAt, createdAt, updatedAt, acknowledgedBy, acknowledgedAt, resolvedBy, resolvedAt, resolutionNote, relatedIncidentId, notifiedAt, escalationNotifiedAt, assessmentState, assessment } ]
  irTemplates: [], // fleet-wide IR runbook templates [ { id, name, incidentKindHint, phases:[{title,targetOffsetMinutes,steps:[{title,description}]}], isDefault, createdAt, updatedAt } ]
  irRunbooks: [], // company-scoped, one per incident [ { id, companyId, incidentId, templateId, templateName, activatedBy, activatedAt, phases, status, completedAt, completedBy, popiaFlag, recommendations, narrative:{draft,approved,approvedBy,approvedAt,model}, createdAt, updatedAt } ]
  trainingModules: [], // fleet-wide awareness-training library [ { id, slug, title, summary, sections:[{heading,body}], isDefault, createdAt, updatedAt } ]
  trainingPacks: [],   // company-scoped personalised packs [ { id, companyId, createdBy, modules(SNAPSHOT), signalSnapshot, narrative:{draft,approved,approvedBy,approvedAt,model}, createdAt, updatedAt } ]
  trainingSessions: [], // company-scoped delivery records [ { id, companyId, packId, deliveredAt, topics, audienceCount, deliveredBy, notes, createdAt } ]
  scanProfiles: {},      // { [companyId]: { enabled, approvedRanges, schedule:{cadence,hour}, intensity } }
  discoveredSubnets: {}, // { [clientId]: [ { cidr, ifaceName, ifaceDesc, ipCount, reportedAt } ] }
  lastScanStatus: {},    // { [companyId]: { clientId, status, detail, at, updatedAt } }
  nextAlertId: 1,
};

// Memoized result of getAggregatedInstalledApps() — see that function. Declared
// here (not beside it) so load(), called during module eval, can invalidate it
// without hitting the temporal dead zone of a later `let`.
let aggregatedAppsCache = null;

function validateStore(data) {
  if (typeof data !== 'object' || data === null) return false;
  if (typeof data.clients !== 'object' || Array.isArray(data.clients)) return false;
  if (typeof data.metrics !== 'object' || Array.isArray(data.metrics)) return false;
  if (!Array.isArray(data.alerts)) return false;
  if (typeof data.nextAlertId !== 'number') return false;
  if (data.companies !== undefined && (typeof data.companies !== 'object' || Array.isArray(data.companies))) return false;
  if (data.users !== undefined && !Array.isArray(data.users)) return false;
  if (data.agentTokens !== undefined && !Array.isArray(data.agentTokens)) return false;
  if (data.actions !== undefined && !Array.isArray(data.actions)) return false;
  return true;
}

// Set true when an EXISTING, non-empty greyline.json could NOT be loaded (bad
// key / corrupt / schema-invalid / unreadable) and we fell back to an empty
// store. index.js refuses to boot in that case, so a stale-key start can't let
// the next save() overwrite real data with an empty DB. A missing / empty /
// legacy-plaintext file is NOT a failure. Exposed via hasLoadFailed().
let _loadFailed = false;
function hasLoadFailed() { return _loadFailed; }

function load() {
  _loadFailed = false;
  if (!fs.existsSync(DB_FILE)) return;
  let raw;
  try {
    raw = fs.readFileSync(DB_FILE, 'utf8').trim();
  } catch (e) {
    // An existing file we can't even read (e.g. wrong owner / EACCES). Refusing
    // beats wiping — flag it and let index.js stop.
    console.warn('[DB] Could not read DB file, starting fresh:', e.message);
    _loadFailed = true;
    return;
  }
  if (raw.length === 0) return; // empty file: no data to lose
  try {
    let plaintext;
    // A file starting with "{" is plaintext JSON — UNAUTHENTICATED. Loading it
    // trusts on-disk bytes that anyone with FS write access (but no DB_KEY) could
    // forge (fake admin users, minted tokens, reset audit chain), defeating the
    // integrity guarantee of encryption-at-rest. So the legacy-migration path is
    // opt-in only (GREYLINE_ALLOW_PLAINTEXT_MIGRATION=1, one-shot during a real
    // migration); by default an undecryptable/plaintext file fails closed.
    if (raw.startsWith('{')) {
      if (process.env.GREYLINE_ALLOW_PLAINTEXT_MIGRATION === '1') {
        plaintext = raw;
        console.warn('[DB] Loaded unencrypted database (migration flag set) — will encrypt on next save.');
      } else {
        console.error('[DB] Refusing to load a plaintext (unencrypted) greyline.json — set GREYLINE_ALLOW_PLAINTEXT_MIGRATION=1 for a one-time migration.');
        _loadFailed = true;
        return;
      }
    } else {
      plaintext = decrypt(raw);
    }
    const parsed = JSON.parse(plaintext);
    if (!validateStore(parsed)) {
      console.error('[DB] greyline.json failed schema validation — starting fresh to avoid corrupt state.');
      _loadFailed = true;
      return;
    }
    store = parsed;
    store.users ??= [];
    store.agentTokens ??= [];
    store.orchestratorTokens ??= [];
    store.enrollmentCodes ??= [];
    store.actions ??= [];
    store.installedApps ??= {};
    store.auditAnchors ??= [];
    store.decommissioned ??= [];
    store.securityScans ??= [];
    store.securityFindings ??= [];
    store.emailThreatEvents ??= [];
    store.edrAlertEvents ??= [];
    store.complianceAttestations ??= [];
    store.incidents ??= [];
    store.irTemplates ??= [];
    if (store.irTemplates.length === 0) store.irTemplates = _buildDefaultIrTemplates();
    store.irRunbooks ??= [];
    store.trainingModules ??= [];
    if (store.trainingModules.length === 0) store.trainingModules = _buildDefaultTrainingModules();
    store.trainingPacks ??= [];
    store.trainingSessions ??= [];
    store.scanProfiles ??= {};
    store.discoveredSubnets ??= {};
    store.lastScanStatus ??= {};
    store.lastRetentionRunAt ??= null;
    invalidateAggregatedAppsCache();
  } catch (e) {
    console.warn('[DB] Could not load DB file, starting fresh:', e.message);
    _loadFailed = true;
  }
}

// Atomic, durable persist: encrypt → write to a temp file → fsync → rename over
// the real file (rename is atomic on the same filesystem). A crash mid-write can
// now only leave a stray .tmp, never a truncated/undecryptable greyline.json.
// Before each rename we snapshot the last-good file to .bak as a recovery point.
function save() {
  _pendingSave = false;
  try {
    const payload = encrypt(JSON.stringify(store));
    const tmp = `${DB_FILE}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, payload);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (fs.existsSync(DB_FILE)) {
      try { fs.copyFileSync(DB_FILE, `${DB_FILE}.bak`); } catch (e) { /* backup is best-effort */ }
    }
    fs.renameSync(tmp, DB_FILE);
  } catch (e) {
    console.error('[DB] Save error:', e.message);
  }
}

// Prune expired records across the cybersec collections (see
// security/retention.js). Never touches the audit chain. Safe to call
// repeatedly. `now` injectable for tests.
//
// Persists once per run rather than only when something was pruned: the POPIA
// data-minimisation control cites a DATED sweep, so a run that pruned nothing
// must still leave proof it happened. At the 24h sweep cadence that is one
// extra write a day.
function runRetention(now = Date.now()) {
  const counts = pruneExpired(store, now, _retentionConfig);
  store.lastRetentionRunAt = now;
  save();
  return counts;
}

// Epoch-ms of the last completed retention sweep, or null if none has run.
function getLastRetentionRunAt() {
  return store.lastRetentionRunAt ?? null;
}

// Debounced persist for high-frequency writes. Coalesces a burst of in-memory
// updates into a single atomic save so we don't re-encrypt the whole store on
// every health report / alert / action / client upsert. The periodic flush
// (below) and the shutdown handlers guarantee the dirty state is never lost.
//
// Used by: agent heartbeats (recordHeartbeat), and — since Fix Task 6 of the
// perf plan (2026-07-03) — the other high-frequency operational writers:
// insertAlert/resolveAlert/deleteAlert, insertAction/updateActionResult/
// deleteActions, upsertClient/setInstalledApps/recordBackupResult, and
// touchAgentToken/touchOrchestratorToken (pure lastSeen bookkeeping on every
// agent socket connect).
//
// Accepted tradeoff: a hard crash inside the ~200ms debounce window can lose
// the last moment of alert/action/telemetry rows — same risk class heartbeats
// already carry today. appendAuditEvent, recordAuditAnchor,
// recordCheckpointAttestation, setDispatchHalt (kill-switch durability), and
// all user/token/company/enrollment-code create/update/revoke + updateClient/
// deleteClient are deliberately NOT routed through this scheduler: audit-chain
// integrity and kill-switch state must never be lost, so those stay a
// synchronous save() on every call.
let _pendingSave = false;
let _saveTimer = null;
function scheduleSave() {
  _pendingSave = true;
  if (_saveTimer) return;
  _saveTimer = setTimeout(() => {
    _saveTimer = null;
    if (_pendingSave) save();
  }, 200);
  _saveTimer.unref?.();
}

// Flush any pending debounced write synchronously (shutdown / explicit durability).
function flush() {
  if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null; }
  if (_pendingSave) save();
}

load();

// Seed default IR runbook templates on a true first-run. load()'s irTemplates
// guard (above) only runs inside the try-block that fires when DB_FILE already
// exists and parses successfully — it never runs before the very first save,
// when there is no file yet. This mirrors migrateCompanies() below: an
// unconditional post-load() check against current in-memory state. Empty is
// the only signal available, and delete-protection on defaults/last-remaining
// guarantees non-empty always means "already seeded", so this never clobbers
// live edits on a normal restart (see load()'s guard for that case).
if (store.irTemplates.length === 0) {
  store.irTemplates = _buildDefaultIrTemplates();
  save();
}

// Seed default awareness-training modules on a true first-run — same rationale
// as the irTemplates first-run seed immediately above.
if (store.trainingModules.length === 0) {
  store.trainingModules = _buildDefaultTrainingModules();
  save();
}

// Migrate free-text company strings to Company entities on first run
function migrateCompanies() {
  if (store.companies && Object.keys(store.companies).length > 0) return;
  if (!store.companies) store.companies = {};

  const companyNames = new Set();
  Object.values(store.clients).forEach(c => {
    if (c.company && c.company.trim()) companyNames.add(c.company.trim());
  });

  for (const name of companyNames) {
    const id = crypto.randomUUID();
    store.companies[id] = {
      id,
      name,
      contactName: '',
      contactEmail: '',
      alertThresholds: {},
      notifyEmails: [],
      notifySeverities: ['CRITICAL'],
      notifyEnabled: false,
      createdAt: Date.now(),
    };
    Object.values(store.clients).forEach(c => {
      if (c.company && c.company.trim() === name) {
        c.companyId = id;
      }
    });
  }
  if (companyNames.size > 0) {
    console.log(`[DB] Migrated ${companyNames.size} companies from device records`);
    save();
  }
}
migrateCompanies();

// Periodic backstop flush (also persists any debounced heartbeat state).
setInterval(flush, 30000).unref();

// Flush pending writes on shutdown so a debounced heartbeat is never lost.
let _shutdownHooked = false;
function _installShutdownFlush() {
  if (_shutdownHooked) return;
  _shutdownHooked = true;
  const onExit = () => { try { flush(); } catch (e) { /* best-effort */ } };
  process.once('exit', onExit);
  process.once('SIGINT', () => { onExit(); process.exit(0); });
  process.once('SIGTERM', () => { onExit(); process.exit(0); });
}
if (process.env.NODE_ENV !== 'test') _installShutdownFlush();

// ── Clients ────────────────────────────────────────────────────────────────

function upsertClient(fields) {
  store.clients[fields.id] = { ...store.clients[fields.id], ...fields };
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
}

// High-frequency heartbeat path: update liveness fields + append a metric, then
// persist via the debounced scheduler instead of a synchronous full-store write
// on every report. Returns nothing — fire-and-forget from the socket handler.
function recordHeartbeat(clientId, metric) {
  store.clients[clientId] = { ...store.clients[clientId], id: clientId, last_seen: metric.timestamp, status: 'online' };
  insertMetric(clientId, metric);
  scheduleSave();
}

function recordBackupResult(clientId, result) {
  const c = store.clients[clientId];
  if (!c) return null;
  c.backupState = {
    lastStatus: result.status,
    lastBackupAt: result.status === 'ok' ? Date.now() : (c.backupState?.lastBackupAt ?? null),
    lastResultAt: Date.now(),
    lastError: result.status === 'ok' ? null : (result.error || 'unknown'),
  };
  scheduleSave();
  return c.backupState;
}

function getBackupState(clientId) {
  return store.clients[clientId]?.backupState || null;
}

function deleteClient(id) {
  if (!store.clients[id]) return false;
  delete store.clients[id];
  delete store.metrics[id];
  store.alerts = store.alerts.filter(a => a.client_id !== id);
  save();
  return true;
}

function updateClient(id, fields) {
  if (!store.clients[id]) return null;
  const allowed = ['name', 'company', 'notes', 'companyId', 'serverProfile', 'backupProfile', 'ransomwareProfile', 'operatorEnforce', 'autoIRProfile', 'backupRepoDescriptor'];
  allowed.forEach(k => { if (fields[k] !== undefined) store.clients[id][k] = fields[k]; });
  if (fields.companyId !== undefined) {
    const company = store.companies[fields.companyId];
    store.clients[id].company = company ? company.name : '';
  }
  save();
  return store.clients[id];
}

function getClient(id) {
  return store.clients[id] || null;
}

function getAllClients() {
  return Object.values(store.clients)
    .sort((a, b) => (b.last_seen || 0) - (a.last_seen || 0));
}

// Non-sorting IP lookup for the SOC correlation hot path: getAllClients()
// sorts the whole fleet per call, which recordSignal would otherwise pay once
// per ingested signal. Company-scoped — never a cross-tenant match.
function findClientByIpAndCompany(companyId, ip) {
  return Object.values(store.clients).find((c) => c.ip === ip && c.companyId === companyId) || null;
}

// ── Metrics ────────────────────────────────────────────────────────────────

function insertMetric(clientId, metric) {
  if (!store.metrics[clientId]) store.metrics[clientId] = [];
  store.metrics[clientId].push(metric);
  if (store.metrics[clientId].length > MAX_METRICS_PER_CLIENT) {
    store.metrics[clientId].shift();
  }
}

function getLatestMetric(clientId) {
  const arr = store.metrics[clientId];
  return arr && arr.length > 0 ? arr[arr.length - 1] : null;
}

function getMetricHistory(clientId, limit = 100) {
  const arr = store.metrics[clientId] || [];
  return arr.slice(-limit);
}

// ── Alerts ─────────────────────────────────────────────────────────────────

function insertAlert(alert) {
  const entry = { ...alert, id: store.nextAlertId++, resolved: false };
  store.alerts.unshift(entry);
  if (store.alerts.length > MAX_ALERTS) store.alerts.pop();
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
  return entry;
}

function getAlertById(id) {
  return store.alerts.find(a => a.id === id) || null;
}

function resolveAlert(id) {
  const alert = store.alerts.find(a => a.id === id);
  if (!alert) return null;
  alert.resolved = true;
  alert.resolved_at = Date.now();
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
  return alert;
}

// ── Server-class alerts (SP2 signal bridge) ────────────────────────────────
// Server signals are deduped/resolved by stable identity (client, kind,
// service) rather than numeric id — the agent doesn't know row ids.

// Categories routed to PSR (the brain) that share the open/dedup/resolve +
// staleness machinery. Server-health + ransomware.
const PSR_CATEGORIES = new Set(['server', 'ransomware']);

function findOpenServerAlert(clientId, kind, service) {
  return store.alerts.find(a =>
    a.client_id === clientId && PSR_CATEGORIES.has(a.category) && !a.resolved &&
    a.kind === kind && (a.service ?? null) === (service ?? null)
  ) || null;
}

// End-user-device alerts (fixit path) dedup by (client, type): while an
// unresolved alert for the same condition is open, re-fires are dropped
// entirely — one alert per issue until a technician resolves it, then the
// same condition may fire again. Null/absent type never matches (falls
// through to insert), so PSR rows (keyed by kind, no type) can't collide.
function findOpenDeviceAlert(clientId, type) {
  if (type == null) return null;
  return store.alerts.find(a =>
    a.client_id === clientId && !a.resolved &&
    !PSR_CATEGORIES.has(a.category) && a.type === type
  ) || null;
}

// Event-class dedup: same as findOpenDeviceAlert but keyed by detail too, so
// a NEW occurrence (new shutdown timestamp / new malware PID in detail) inserts
// even while an older alert of the same type is open, while a byte-identical
// re-fire (agent-restart replay) is still dropped. Null detail never matches.
function findOpenDeviceAlertByDetail(clientId, type, detail) {
  if (type == null || detail == null) return null;
  return store.alerts.find(a =>
    a.client_id === clientId && !a.resolved &&
    !PSR_CATEGORIES.has(a.category) && a.type === type && a.detail === detail
  ) || null;
}

// Storm guard for event-class types: rows themselves are the counter (open or
// resolved — a resolved row still counts toward the rolling window).
function countRecentDeviceAlerts(clientId, type, sinceTs) {
  return store.alerts.filter(a =>
    a.client_id === clientId && !PSR_CATEGORIES.has(a.category) &&
    a.type === type && a.timestamp >= sinceTs
  ).length;
}

// Remind-class sweep query: open posture alerts whose last notification is
// older than the cadence. Falls back to `timestamp` for rows inserted before
// last_notified_at existed.
function getDueReminderAlerts(now, remindMs) {
  return store.alerts.filter(a =>
    !a.resolved && !PSR_CATEGORIES.has(a.category) &&
    a.type != null && REMIND_TYPES.has(a.type) &&
    (now - (a.last_notified_at ?? a.timestamp)) > remindMs
  );
}

function touchAlertNotified(id, ts) {
  const alert = store.alerts.find(a => a.id === id);
  if (!alert) return null;
  alert.last_notified_at = ts;
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
  return alert;
}

function resolveServerAlert(clientId, kind, service) {
  let first = null;
  // resolve every open match — duplicates (invariant violations) must not
  // linger as zombie alerts
  for (;;) {
    const alert = findOpenServerAlert(clientId, kind, service);
    if (!alert) break;
    const resolved = resolveAlert(alert.id);
    if (!first) first = resolved;
  }
  return first;
}

// Refresh liveness on an open server alert (called on each refire) so the
// staleness reaper can tell a still-firing condition from a recovered one.
function touchServerAlert(id, ts) {
  const alert = store.alerts.find(a => a.id === id);
  if (!alert) return null;
  alert.last_firing_at = ts;
  save();
  return alert;
}

// Reconnect handshake: restart the staleness clock on every open server alert
// of a client that just came back online. A device that slept/disconnected past
// the staleness window would otherwise lose the race between reconnect and its
// next probe refire — the reaper's first tick would phantom-resolve the row and
// the refire minutes later would insert (and email) a duplicate.
function touchServerAlertsForClient(clientId, ts) {
  const open = store.alerts.filter(a =>
    a.client_id === clientId && PSR_CATEGORIES.has(a.category) && !a.resolved);
  if (!open.length) return [];
  for (const a of open) a.last_firing_at = ts;
  save();
  return open;
}

// Reaper: server signals re-fire every ~30 min while bad, so an open server
// alert with no refire in maxAgeMs is proof the condition recovered but its
// resolved signal was lost (dropped emit, or agent restarted during recovery).
// Resolve those and return them so the caller can forward synthetic resolved
// webhooks to PSR. Falls back to `timestamp` when last_firing_at is absent
// (e.g. an alert inserted before this field existed).
//
// backup_* kinds are excluded: backups run daily, so any open backup alert
// would be phantom-resolved by the 75-min window long before the next run.
// Backup alerts are event-driven and resolved only by a successful backup.
//
// Offline clients are excluded: "no refire" is only evidence of recovery while
// the agent is connected. A sleeping laptop (or crashed server) can't refire —
// phantom-resolving its alerts made every wake re-insert + re-email the same
// still-true condition (the updates_stale email storm, 2026-07-13). A missing
// client record still sweeps (decommissioned device's alerts shouldn't zombie).
function sweepStaleServerAlerts(now, maxAgeMs) {
  const stale = store.alerts.filter(a =>
    PSR_CATEGORIES.has(a.category) && !a.resolved &&
    !String(a.kind || '').startsWith('backup_') &&
    !String(a.kind || '').startsWith('ransomware_') &&
    (store.clients[a.client_id] ? store.clients[a.client_id].status === 'online' : true) &&
    (now - (a.last_firing_at ?? a.timestamp)) > maxAgeMs
  );
  for (const a of stale) {
    a.resolved = true;
    a.resolved_at = now;
  }
  if (stale.length) save();
  return stale;
}

function deleteAlert(id) {
  const idx = store.alerts.findIndex(a => a.id === id);
  if (idx === -1) return false;
  store.alerts.splice(idx, 1);
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
  return true;
}

function getAlerts(limit = 200) {
  return store.alerts.slice(0, limit);
}

function getClientAlerts(clientId, limit = 100) {
  return store.alerts
    .filter(a => a.client_id === clientId)
    .slice(0, limit);
}

// ── Companies ─────────────────────────────────────────────────────────────

const DEFAULT_THRESHOLDS = {
  cpu: 85,
  ram: 90,
  disk: 90,
  updateStaleDays: 30,
  // Device distress detection (contention-based; see distress.py). Tunable per
  // company via alertThresholds; pushed to agents via config_update.
  distressLoadRatio: 2.0,
  distressCpuFallbackPercent: 90,
  distressRamPercent: 90,
  distressSwapPercent: 25,
  distressSustainMinutes: 5,
};

function createCompany(fields) {
  const id = crypto.randomUUID();
  const company = {
    id,
    name: fields.name,
    contactName: fields.contactName || '',
    contactEmail: fields.contactEmail || '',
    alertThresholds: fields.alertThresholds || {},
    notifyEmails: fields.notifyEmails || ['alerts@example.com'],
    notifySeverities: fields.notifySeverities || ['CRITICAL', 'WARNING'],
    notifyEnabled: fields.notifyEnabled !== undefined ? fields.notifyEnabled : true,
    psrTenantId: fields.psrTenantId || null,
    createdAt: Date.now(),
  };
  store.companies[id] = company;
  save();
  return company;
}

function updateCompany(id, fields) {
  if (!store.companies[id]) return null;
  const allowed = ['name', 'contactName', 'contactEmail', 'alertThresholds', 'notifyEmails', 'notifySeverities', 'notifyEnabled', 'psrTenantId'];
  allowed.forEach(k => { if (fields[k] !== undefined) store.companies[id][k] = fields[k]; });
  if (fields.name !== undefined) {
    Object.values(store.clients).forEach(c => {
      if (c.companyId === id) c.company = fields.name;
    });
  }
  save();
  return store.companies[id];
}

function deleteCompany(id) {
  if (!store.companies[id]) return false;
  Object.values(store.clients).forEach(c => {
    if (c.companyId === id) {
      c.companyId = null;
      c.company = '';
    }
  });
  delete store.companies[id];
  save();
  return true;
}

function getCompany(id) {
  return store.companies[id] || null;
}

function getCompanyByName(name) {
  const norm = String(name || '').trim().toLowerCase();
  if (!norm) return null;
  return Object.values(store.companies).find(c => String(c.name).trim().toLowerCase() === norm) || null;
}

function getAllCompanies() {
  return Object.values(store.companies).sort((a, b) => a.name.localeCompare(b.name));
}

function getCompanyForClient(clientId) {
  const client = store.clients[clientId];
  if (!client || !client.companyId) return null;
  return store.companies[client.companyId] || null;
}

function getMergedThresholds(companyId) {
  const company = store.companies[companyId];
  if (!company) return { ...DEFAULT_THRESHOLDS };
  return { ...DEFAULT_THRESHOLDS, ...company.alertThresholds };
}

// ── Users ──────────────────────────────────────────────────────────────────

function createUser({ email, passwordHash, role = 'admin', companyIds = [] } = {}) {
  if (!email || typeof email !== 'string') throw new Error('email required');
  const normalized = email.toLowerCase();
  if (store.users.some(u => u.email === normalized)) {
    throw new Error(`user with email ${normalized} already exists`);
  }
  const user = {
    id: crypto.randomUUID(),
    email: normalized,
    passwordHash,
    role,
    companyIds,
    createdAt: Date.now(),
  };
  store.users.push(user);
  save();
  return user;
}

function getUserByEmail(email) {
  if (!email || typeof email !== 'string') return undefined;
  const normalized = email.toLowerCase();
  return store.users.find(u => u.email === normalized);
}

function getUserById(id) {
  return store.users.find(u => u.id === id);
}

// Update a user's MFA fields. Allowed: mfaEnabled, mfaSecret, mfaPendingSecret, mfaBackupCodes.
function updateUserMfa(userId, fields) {
  const u = store.users.find(x => x.id === userId);
  if (!u) return false;
  const allowed = ['mfaEnabled', 'mfaSecret', 'mfaPendingSecret', 'mfaBackupCodes'];
  for (const k of allowed) if (k in fields) u[k] = fields[k];
  save();
  return true;
}

// ── Operator signing keys (SP-4 Wave C, human-path crypto) ───────────────────
function addUserSigningKey(userId, { keyId, pub, label } = {}) {
  const u = store.users.find(x => x.id === userId);
  if (!u) return false;
  u.signingKeys ??= [];
  if (u.signingKeys.some(k => k.keyId === keyId)) return true; // idempotent
  u.signingKeys.push({ keyId, pub, label: label || '', enrolledAt: Date.now() });
  save();
  return true;
}

function removeUserSigningKey(userId, keyId) {
  const u = store.users.find(x => x.id === userId);
  if (!u || !Array.isArray(u.signingKeys)) return false;
  const before = u.signingKeys.length;
  u.signingKeys = u.signingKeys.filter(k => k.keyId !== keyId);
  if (u.signingKeys.length !== before) save();
  return true;
}

function getUserSigningKeys(userId) {
  const u = store.users.find(x => x.id === userId);
  return (u?.signingKeys || []).map(k => ({ keyId: k.keyId, label: k.label, enrolledAt: k.enrolledAt }));
}

function getAllOperatorKeys() {
  const out = [];
  for (const u of store.users) {
    for (const k of (u.signingKeys || [])) out.push({ keyId: k.keyId, pub: k.pub });
  }
  return out;
}

// Just one user's enrolled signing keys. The monitor verifies an operator-signed
// action against ONLY the session user's keys (not the global set), so a recorded
// signer userId is cryptographically the actual signer — non-repudiation. The agent
// still verifies against the global operator keys (it has no session context).
function getOperatorKeysForUser(userId) {
  const u = store.users.find((x) => x.id === userId);
  if (!u || !Array.isArray(u.signingKeys)) return [];
  return u.signingKeys.map((k) => ({ keyId: k.keyId, pub: k.pub }));
}

// ── Agent Tokens ───────────────────────────────────────────────────────────

function createAgentToken({ clientId, tokenHash }) {
  const rec = {
    id: crypto.randomUUID(),
    clientId,
    tokenHash,
    createdAt: Date.now(),
    revokedAt: null,
    lastSeenAt: null,
  };
  store.agentTokens.push(rec);
  save();
  return rec;
}

function getAgentTokenByHash(hash) {
  return store.agentTokens.find(t => t.tokenHash === hash && !t.revokedAt);
}

function revokeAgentToken(id) {
  const t = store.agentTokens.find(x => x.id === id);
  if (!t) return false;
  t.revokedAt = Date.now();
  save();
  return true;
}

function touchAgentToken(id) {
  const t = store.agentTokens.find(x => x.id === id);
  if (!t) return false;
  t.lastSeenAt = Date.now();
  scheduleSave(); // high-frequency writer (every agent socket connect) — see scheduleSave() tradeoff comment
  return true;
}

function getAgentTokensForClient(clientId) {
  return store.agentTokens
    .filter(t => t.clientId === clientId && !t.revokedAt)
    .map(({ tokenHash, ...rest }) => rest);
}

// ── Orchestrator Tokens (per-tenant service auth for /api/actions) ───────────

function createOrchestratorToken({ companyId, tokenHash, label = null }) {
  const rec = {
    id: crypto.randomUUID(),
    companyId,
    label,
    tokenHash,
    createdAt: Date.now(),
    revokedAt: null,
    lastSeenAt: null,
  };
  store.orchestratorTokens.push(rec);
  save();
  return rec;
}

function getOrchestratorTokenByHash(hash) {
  return store.orchestratorTokens.find(t => t.tokenHash === hash && !t.revokedAt);
}

function revokeOrchestratorToken(id) {
  const t = store.orchestratorTokens.find(x => x.id === id);
  if (!t) return false;
  t.revokedAt = Date.now();
  save();
  return true;
}

function touchOrchestratorToken(id) {
  const t = store.orchestratorTokens.find(x => x.id === id);
  if (!t) return false;
  t.lastSeenAt = Date.now();
  scheduleSave(); // high-frequency writer (every orchestrator-authed request) — see scheduleSave() tradeoff comment
  return true;
}

function listOrchestratorTokens() {
  return store.orchestratorTokens.map(({ tokenHash, ...rest }) => rest);
}

function getOrchestratorTokensForCompany(companyId) {
  return store.orchestratorTokens
    .filter(t => t.companyId === companyId && !t.revokedAt)
    .map(({ tokenHash, ...rest }) => rest);
}

// ── Enrollment Codes (per-company device onboarding vouchers) ────────────────

function createEnrollmentCode({ codeHash, companyId, companyName, label = null, maxUses, expiresAt, createdBy }) {
  const rec = {
    id: crypto.randomUUID(), codeHash, companyId, companyName, label,
    maxUses, usedCount: 0, expiresAt, createdBy, createdAt: Date.now(),
    lastUsedAt: null, revoked: false,
  };
  store.enrollmentCodes.push(rec);
  save();
  return rec;
}

function getEnrollmentCodeByHash(hash) {
  return store.enrollmentCodes.find(c => c.codeHash === hash);
}

function listEnrollmentCodes() {
  return [...store.enrollmentCodes].sort((a, b) => b.createdAt - a.createdAt).map(({ codeHash, ...rest }) => rest);
}

function consumeEnrollmentCodeUse(id) {
  const c = store.enrollmentCodes.find(x => x.id === id);
  if (!c) return false;
  c.usedCount += 1;
  c.lastUsedAt = Date.now();
  save();
  return true;
}

function revokeEnrollmentCode(id) {
  const c = store.enrollmentCodes.find(x => x.id === id);
  if (!c) return false;
  c.revoked = true;
  save();
  return true;
}

// ── Decommission Tombstones ──────────────────────────────────────────────────
// A tombstone permanently blocks a device (by clientId) or company (by id AND
// normalized name — the legacy onboard path find-or-creates companies by free-
// text name) from reconnecting or re-onboarding. Lifted via removeTombstone.

function _normCompanyName(name) {
  return String(name || '').trim().toLowerCase();
}

function addTombstone({ kind, clientId = null, companyId = null, companyName = null, psrTenantId = null, displayName, decommissionedBy, warnings = [] }) {
  const rec = {
    id: crypto.randomUUID(),
    kind, clientId, companyId,
    companyName: companyName === null ? null : _normCompanyName(companyName),
    psrTenantId,
    displayName,
    decommissionedAt: Date.now(),
    decommissionedBy,
    warnings,
  };
  store.decommissioned.push(rec);
  save();
  return rec;
}

function getTombstoneForClient(clientId) {
  return store.decommissioned.find(t => t.kind === 'device' && t.clientId === clientId) || null;
}

function getTombstoneForCompanyName(name) {
  const norm = _normCompanyName(name);
  if (!norm) return null;
  return store.decommissioned.find(t => t.kind === 'company' && t.companyName === norm) || null;
}

function getTombstoneForCompanyId(companyId) {
  return store.decommissioned.find(t => t.kind === 'company' && t.companyId === companyId) || null;
}

function listTombstones() {
  return [...store.decommissioned].sort((a, b) => b.decommissionedAt - a.decommissionedAt);
}

function removeTombstone(id) {
  const before = store.decommissioned.length;
  store.decommissioned = store.decommissioned.filter(t => t.id !== id);
  if (store.decommissioned.length === before) return false;
  save();
  return true;
}

function updateTombstoneWarnings(id, warnings) {
  const t = store.decommissioned.find(x => x.id === id);
  if (!t) return false;
  t.warnings = warnings;
  save();
  return true;
}

// Purge a decommissioned client's remaining data (deleteClient already clears
// metrics + alerts). Returns counts for the route's result payload.
function purgeClientData(clientId) {
  const beforeActions = store.actions.length;
  store.actions = store.actions.filter(a => a.clientId !== clientId);
  const actions = beforeActions - store.actions.length;
  let installedApps = 0;
  if (store.installedApps[clientId]) {
    delete store.installedApps[clientId];
    invalidateAggregatedAppsCache();
    installedApps = 1;
  }
  save();
  return { actions, installedApps };
}

// Test-only: wipe all collections except users (so the logged-in test user
// survives across beforeEach). NODE_ENV gate prevents accidental prod use.
function _resetForTests() {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('_resetForTests is only available when NODE_ENV=test');
  }
  store.clients = {};
  store.metrics = {};
  store.alerts = [];
  store.companies = {};
  store.agentTokens = [];
  store.orchestratorTokens = [];
  store.enrollmentCodes = [];
  store.actions = [];
  store.installedApps = {};
  store.decommissioned = [];
  store.dispatchHalt = { fleet: { halted: false, by: null, at: null, reason: null }, companies: {}, clients: {} };
  store.auditChain = [];
  store.auditAnchors = [];
  store.securityScans = [];
  store.securityFindings = [];
  store.emailThreatEvents = [];
  store.edrAlertEvents = [];
  store.complianceAttestations = [];
  store.incidents = [];
  store.irTemplates = _buildDefaultIrTemplates();
  store.irRunbooks = [];
  store.trainingModules = _buildDefaultTrainingModules();
  store.trainingPacks = [];
  store.trainingSessions = [];
  store.scanProfiles = {};
  store.discoveredSubnets = {};
  store.lastScanStatus = {};
  store.lastRetentionRunAt = null;
  store.nextAlertId = 1;
  invalidateAggregatedAppsCache();
}

// ── Actions history ──────────────────────────────────────────────────────────

function insertAction(record) {
  store.actions.unshift({ ...record });
  if (store.actions.length > MAX_ACTIONS) store.actions.length = MAX_ACTIONS;
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
}

function getActionById(id) {
  return store.actions.find(x => x.id === id) || null;
}

function updateActionResult(id, result) {
  const a = store.actions.find(x => x.id === id);
  if (!a) return null;
  Object.assign(a, result);
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
  return a;
}

// Filter: { companyId?, clientId?, status?, type?, since?, q?, limit? }.
// `clientId` takes precedence over `companyId`. All filters AND-combine.
// Default limit 20, hard-capped at 200.
function getRecentActions(filter = {}) {
  const limit = Math.min(Math.max(Number(filter.limit) || 20, 1), 200);
  let out = store.actions;

  // Authorization scope (from the route layer): when a Set is supplied, only
  // rows on those clientIds are ever returned, regardless of the caller-supplied
  // companyId/clientId filters. `null`/undefined = unrestricted (admin).
  if (filter.allowedClientIds instanceof Set) {
    out = out.filter(a => filter.allowedClientIds.has(a.clientId));
  }

  if (filter.clientId) {
    out = out.filter(a => a.clientId === filter.clientId);
  } else if (filter.companyId) {
    const clientIdsInCompany = new Set(
      Object.values(store.clients).filter(c => c.companyId === filter.companyId).map(c => c.id),
    );
    out = out.filter(a => clientIdsInCompany.has(a.clientId));
  }

  if (filter.status) {
    out = out.filter(a => a.status === filter.status);
  }
  if (filter.type) {
    out = out.filter(a => a.type === filter.type);
  }
  if (filter.since !== undefined && filter.since !== null && filter.since !== '') {
    const sinceMs = Number(filter.since);
    if (Number.isFinite(sinceMs)) {
      out = out.filter(a => a.dispatchedAt >= sinceMs);
    }
  }
  if (filter.q) {
    const needle = String(filter.q).toLowerCase();
    out = out.filter(a =>
      String(a.type).toLowerCase().includes(needle)
      || JSON.stringify(a.payload ?? {}).toLowerCase().includes(needle)
      || String(a.stderr ?? '').toLowerCase().includes(needle),
    );
  }

  return out.slice(0, limit);
}

// Removes rows where row.id is in ids. Returns count actually removed.
// Idempotent — deleting an already-gone id counts as 0.
function deleteActions(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  const set = new Set(ids);
  const before = store.actions.length;
  store.actions = store.actions.filter(a => !set.has(a.id));
  const deleted = before - store.actions.length;
  if (deleted > 0) scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
  return deleted;
}

// ── Installed apps ───────────────────────────────────────────────────────────

// The aggregate is O(devices × apps) to rebuild, so getAggregatedInstalledApps()
// caches it in aggregatedAppsCache (declared up top). We invalidate on any write
// to installedApps (setInstalledApps), on a full DB reload (load), and on reset.
function invalidateAggregatedAppsCache() {
  aggregatedAppsCache = null;
}

function setInstalledApps(clientId, apps, collectedAt) {
  store.installedApps[clientId] = { apps, collectedAt };
  invalidateAggregatedAppsCache();
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
}

function getInstalledApps(clientId) {
  return store.installedApps[clientId] ?? null;
}

function getAggregatedInstalledApps() {
  if (aggregatedAppsCache !== null) return aggregatedAppsCache;
  const byName = new Map();
  for (const [clientId, snapshot] of Object.entries(store.installedApps)) {
    for (const app of snapshot.apps ?? []) {
      const key = app.name;
      if (!byName.has(key)) byName.set(key, { name: key, versions: new Set(), devices: [] });
      const agg = byName.get(key);
      agg.versions.add(app.version);
      agg.devices.push({
        clientId,
        version: app.version,
        outdated: !!app.outdated,
        latestVersion: app.latestVersion ?? null,
      });
    }
  }
  aggregatedAppsCache = [...byName.values()].map(a => ({ ...a, versions: [...a.versions].sort() }));
  return aggregatedAppsCache;
}

// ── Dispatch halt (kill-switch) ────────────────────────────────────────────
function getDispatchHalt() {
  if (!store.dispatchHalt) {
    store.dispatchHalt = { fleet: { halted: false, by: null, at: null, reason: null }, companies: {}, clients: {} };
  }
  return store.dispatchHalt;
}

// scope: 'fleet' | 'company' | 'client'; id: null for fleet, else companyId/clientId.
// Clearing a scoped (company/client) halt deletes the entry; fleet is always present.
function setDispatchHalt(scope, id, halted, meta = {}) {
  const state = getDispatchHalt();
  const entry = { halted: !!halted, by: meta.by || null, at: new Date().toISOString(), reason: meta.reason || null };
  if (scope === 'fleet') {
    state.fleet = entry;
  } else if (scope === 'company') {
    if (halted) state.companies[id] = entry; else delete state.companies[id];
  } else if (scope === 'client') {
    if (halted) state.clients[id] = entry; else delete state.clients[id];
  } else {
    throw new Error(`unknown halt scope: ${scope}`);
  }
  save();
  return state;
}

// ── Security Scans & Findings (vulnerability management) ────────────────────

const SEVERITY_RANK = { CRITICAL: 3, WARNING: 2, INFO: 1 };

function _findingToApi(f) {
  return {
    id: f.id, fingerprint: f.fingerprint, severity: f.severity, category: f.category, deviceIp: f.deviceIp,
    title: f.title, message: f.message, recommendation: f.recommendation, cveId: f.cveId, cvss: f.cvss,
    triageAction: f.triageAction ?? null, triageReason: f.triageReason ?? null, triageConfidence: f.triageConfidence ?? null,
    status: f.status, isNew: f.isNew,
  };
}

function createSecurityScanWithFindings({ companyId, scan, findings, newCount, resolvedCount }) {
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  store.securityScans.push({
    id, companyId, company: scan.company, source: scan.source, toolVersion: scan.toolVersion ?? null,
    scannedAt: scan.scannedAt, riskScore: scan.riskScore, riskLevel: scan.riskLevel,
    deviceCount: scan.deviceCount, rawSummary: scan.rawSummary ?? {}, newCount, resolvedCount, createdAt,
  });
  const rows = [];
  for (const f of findings) {
    const row = {
      id: crypto.randomUUID(), scanId: id, companyId,
      fingerprint: f.fingerprint, severity: f.severity, category: f.category, deviceIp: f.deviceIp,
      title: f.title, message: f.message, recommendation: f.recommendation, cveId: f.cveId, cvss: f.cvss,
      status: f.status, isNew: f.isNew, firstSeenAt: f.firstSeenAt, lastSeenAt: f.lastSeenAt,
      triageAction: f.triage?.action ?? null, triageReason: f.triage?.reason ?? null,
      triageConfidence: f.triage?.confidence ?? null, triageModel: f.triage?.model ?? null, createdAt,
    };
    store.securityFindings.push(row);
    rows.push(row);
  }
  save();
  // Findings returned with their generated ids so ingest can feed the SOC
  // brain without re-filtering the whole findings collection by scanId.
  return { id, findings: rows };
}

function _latestScanForCompany(companyId) {
  return store.securityScans
    .filter((s) => s.companyId === companyId)
    .sort((a, b) => (b.scannedAt - a.scannedAt) || (b.createdAt - a.createdAt))[0] || null;
}

function getLatestScanFindings(companyId) {
  const latest = _latestScanForCompany(companyId);
  if (!latest) return [];
  return store.securityFindings
    .filter((f) => f.scanId === latest.id)
    .map((f) => ({ fingerprint: f.fingerprint, status: f.status, firstSeenAt: f.firstSeenAt, severity: f.severity }));
}

function getSecurityScan(id) {
  const scan = store.securityScans.find((s) => s.id === id);
  if (!scan) return null;
  const findings = store.securityFindings
    .filter((f) => f.scanId === id)
    .sort((a, b) => (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0))
    .map(_findingToApi);
  return {
    id: scan.id, companyId: scan.companyId, company: scan.company, source: scan.source,
    scannedAt: scan.scannedAt, riskScore: scan.riskScore, riskLevel: scan.riskLevel,
    deviceCount: scan.deviceCount, newCount: scan.newCount, resolvedCount: scan.resolvedCount,
    rawSummary: scan.rawSummary, findings,
  };
}

function listSecurityScans(companyId) {
  return store.securityScans
    .filter((s) => s.companyId === companyId)
    .sort((a, b) => (b.scannedAt - a.scannedAt) || (b.createdAt - a.createdAt))
    .map((s) => ({ id: s.id, scannedAt: s.scannedAt, riskLevel: s.riskLevel, riskScore: s.riskScore, newCount: s.newCount }));
}

function updateSecurityFindingStatus(id, status) {
  const f = store.securityFindings.find((x) => x.id === id);
  if (!f) return null;
  f.status = status;
  save();
  return _findingToApi(f);
}

function securityFindingById(id) {
  return store.securityFindings.find((f) => f.id === id) || null;
}

// ── Email threat events (email security monitoring) ─────────────────────────

function createEmailEvents({ companyId, events }) {
  const createdAt = Date.now();
  const rows = [];
  for (const e of events) {
    const row = {
      id: crypto.randomUUID(), companyId,
      externalId: e.externalId, type: e.type, severity: e.severity, sender: e.sender,
      recipient: e.recipient, subject: e.subject, action: e.action, detectedAt: e.detectedAt, provider: e.provider,
      triageClass: e.triage?.class ?? null, triageReason: e.triage?.reason ?? null,
      triageConfidence: e.triage?.confidence ?? null, triageModel: e.triage?.model ?? null,
      reviewed: false, createdAt,
    };
    store.emailThreatEvents.push(row);
    rows.push(row);
  }
  save();
  return { count: events.length, rows };
}

function listEmailEvents(companyId, { limit = 200 } = {}) {
  return store.emailThreatEvents
    .filter((e) => e.companyId === companyId)
    .sort((a, b) => (b.detectedAt - a.detectedAt) || (b.createdAt - a.createdAt))
    .slice(0, limit);
}

// Unsorted, uncapped company filter for internal passes (ingest dedup, pack
// snapshots) that don't need ordering — skips the O(n log n) sort
// listEmailEvents pays on a collection that only grows.
function listEmailEventsRaw(companyId) {
  return store.emailThreatEvents.filter((e) => e.companyId === companyId);
}

// Notable/escalate events within a window, queried DIRECTLY (not sliced from
// the N most-recent of ALL events) so a spam-heavy client's genuine escalate
// items are never truncated out of the digest while stats still count them.
// Escalate rows are ordered first so that if the (generous) cap is ever hit it
// is routine 'notable' that drops, never an escalation.
function listNotableEmailEvents(companyId, { sinceMs = 0, limit = 5000 } = {}) {
  const rank = { escalate: 0, notable: 1 };
  return store.emailThreatEvents
    .filter((e) => e.companyId === companyId && e.detectedAt >= sinceMs && (e.triageClass === 'notable' || e.triageClass === 'escalate'))
    .sort((a, b) => (rank[a.triageClass] - rank[b.triageClass]) || (b.detectedAt - a.detectedAt) || (b.createdAt - a.createdAt))
    .slice(0, limit);
}

function getEmailEventStats(companyId, sinceMs = 0) {
  const stats = { total: 0, blocked: 0, quarantined: 0, delivered: 0, escalated: 0 };
  for (const e of store.emailThreatEvents) {
    if (e.companyId !== companyId || e.detectedAt < sinceMs) continue;
    stats.total++;
    if (e.action === 'blocked') stats.blocked++;
    else if (e.action === 'quarantined') stats.quarantined++;
    else if (e.action === 'delivered') stats.delivered++;
    if (e.triageClass === 'escalate') stats.escalated++;
  }
  return stats;
}

function getEmailEventById(id) {
  return store.emailThreatEvents.find((e) => e.id === id) || null;
}

function markEmailEventReviewed(id) {
  const e = getEmailEventById(id);
  if (!e) return null;
  e.reviewed = true;
  save();
  return e;
}

// API DTO: strips internal fields (companyId is implied by the scoped route;
// triageModel/createdAt are operational metadata). Same rule as _edrAlertToApi.
function _emailEventToApi(e) {
  return {
    id: e.id, externalId: e.externalId, type: e.type, severity: e.severity,
    sender: e.sender, recipient: e.recipient, subject: e.subject, action: e.action,
    detectedAt: e.detectedAt, provider: e.provider,
    triageClass: e.triageClass, triageReason: e.triageReason,
    triageConfidence: e.triageConfidence, reviewed: e.reviewed,
  };
}

// ── EDR alert events (Defender feed) ─────────────────────────────────────────

function createEdrAlerts({ companyId, alerts }) {
  const createdAt = Date.now();
  const rows = [];
  for (const a of alerts) {
    const row = {
      id: crypto.randomUUID(), companyId,
      externalId: a.externalId, title: a.title, category: a.category, severity: a.severity,
      vendorSeverity: a.vendorSeverity, status: a.status, deviceName: a.deviceName,
      deviceIp: a.deviceIp, user: a.user, detectedAt: a.detectedAt, provider: a.provider,
      triageClass: a.triage?.class ?? null, triageReason: a.triage?.reason ?? null,
      triageConfidence: a.triage?.confidence ?? null, triageModel: a.triage?.model ?? null,
      reviewed: false, createdAt,
    };
    store.edrAlertEvents.push(row);
    rows.push(row);
  }
  save();
  return { count: alerts.length, rows };
}

// Re-sync a previously-stored alert from a later export of the same externalId
// (M8): apply status transitions (active->resolved) and a re-derived
// severity/category so stored 'active'/severity counts don't drift from the
// vendor's current view. Returns the updated row, or null if nothing changed.
function updateEdrAlertByExternalId({ companyId, externalId, status, severity, category, vendorSeverity }) {
  const row = store.edrAlertEvents.find((a) => a.companyId === companyId && a.externalId === externalId);
  if (!row) return null;
  const prevStatus = row.status;
  const prevSeverity = row.severity;
  let changed = false;
  if (status && status !== row.status) { row.status = status; changed = true; }
  if (severity && severity !== row.severity) { row.severity = severity; changed = true; }
  if (category && category !== row.category) { row.category = category; changed = true; }
  if (vendorSeverity && vendorSeverity !== row.vendorSeverity) { row.vendorSeverity = vendorSeverity; changed = true; }
  if (!changed) return null;
  row.updatedAt = Date.now();
  save();
  // The caller needs the BEFORE values to tell a genuine status/severity
  // transition from a category-only edit — a re-activation must reach the SOC
  // brain, a category correction must not.
  return { row, prevStatus, prevSeverity };
}

// Write triage onto an alert row that already exists — used when a re-sync moves
// a row INTO triage candidacy (resolved->active, or INFO->WARNING/CRITICAL).
// Mirrors the flat triage field shape createEdrAlerts writes.
function setEdrAlertTriage(id, triage) {
  const row = store.edrAlertEvents.find((a) => a.id === id);
  if (!row) return null;
  row.triageClass = triage?.class ?? null;
  row.triageReason = triage?.reason ?? null;
  row.triageConfidence = triage?.confidence ?? null;
  row.triageModel = triage?.model ?? null;
  save();
  return row;
}

function listEdrAlerts(companyId, { limit = 200 } = {}) {
  return store.edrAlertEvents
    .filter((a) => a.companyId === companyId)
    .sort((a, b) => (b.detectedAt - a.detectedAt) || (b.createdAt - a.createdAt))
    .slice(0, limit);
}

// Unsorted, uncapped company filter — same rationale as listEmailEventsRaw.
function listEdrAlertsRaw(companyId) {
  return store.edrAlertEvents.filter((a) => a.companyId === companyId);
}

function getEdrAlertById(id) {
  return store.edrAlertEvents.find((a) => a.id === id) || null;
}

function markEdrAlertReviewed(id) {
  const a = getEdrAlertById(id);
  if (!a) return null;
  a.reviewed = true;
  save();
  return a;
}

// API DTO: strips internal fields (companyId is implied by the scoped route;
// triageModel/createdAt are operational metadata).
function _edrAlertToApi(a) {
  return {
    id: a.id, externalId: a.externalId, title: a.title, category: a.category,
    severity: a.severity, vendorSeverity: a.vendorSeverity, status: a.status,
    deviceName: a.deviceName, deviceIp: a.deviceIp, user: a.user,
    detectedAt: a.detectedAt, provider: a.provider,
    triageClass: a.triageClass, triageReason: a.triageReason,
    triageConfidence: a.triageConfidence, reviewed: a.reviewed,
  };
}

// ── Compliance attestations (POPIA) ──────────────────────────────────────────

function _defaultAttestation(companyId) {
  return { companyId, backupsTested: false, encryptionAtRest: false, mfaEnforced: false, awarenessTraining: false, notes: '', attestedBy: null, attestedAt: null };
}

function getComplianceAttestation(companyId) {
  return store.complianceAttestations.find((a) => a.companyId === companyId) || _defaultAttestation(companyId);
}

function upsertComplianceAttestation(companyId, flags, actor) {
  let row = store.complianceAttestations.find((a) => a.companyId === companyId);
  if (!row) { row = _defaultAttestation(companyId); store.complianceAttestations.push(row); }
  row.backupsTested = !!flags.backupsTested;
  row.encryptionAtRest = !!flags.encryptionAtRest;
  row.mfaEnforced = !!flags.mfaEnforced;
  row.awarenessTraining = !!flags.awarenessTraining;
  row.notes = typeof flags.notes === 'string' ? flags.notes.slice(0, 1000) : '';
  row.attestedBy = actor || 'unknown';
  row.attestedAt = Date.now();
  save();
  return row;
}

// ── SOC incidents (unified detection & response) ─────────────────────────────

const MAX_INCIDENTS = 2000;
const INCIDENT_STATUSES = ['open', 'acknowledged', 'resolved'];
// Every correlated signal kind — derive the counts object from this so a newly
// added kind (e.g. edr_alert) can never be silently uncounted in the API again (M7).
const SIGNAL_KINDS = ['endpoint_alert', 'email_threat', 'vuln_finding', 'edr_alert'];

function _incidentToApi(i) {
  const signalCounts = Object.fromEntries(SIGNAL_KINDS.map((k) => [k, 0]));
  for (const r of i.signalRefs) if (signalCounts[r.kind] !== undefined) signalCounts[r.kind]++;
  return {
    id: i.id, companyId: i.companyId, status: i.status, severity: i.severity, title: i.title,
    signalRefs: i.signalRefs, signalCounts, correlationKeys: i.correlationKeys,
    firstSignalAt: i.firstSignalAt, lastSignalAt: i.lastSignalAt, createdAt: i.createdAt, updatedAt: i.updatedAt,
    acknowledgedBy: i.acknowledgedBy, acknowledgedAt: i.acknowledgedAt,
    resolvedBy: i.resolvedBy, resolvedAt: i.resolvedAt, resolutionNote: i.resolutionNote,
    relatedIncidentId: i.relatedIncidentId, notifiedAt: i.notifiedAt, escalationNotifiedAt: i.escalationNotifiedAt,
    assessmentState: i.assessmentState, assessment: i.assessment,
  };
}

function createIncident({ companyId, severity, title, signalRef, correlationKeys, signalAt, relatedIncidentId = null }) {
  const now = Date.now();
  const row = {
    id: crypto.randomUUID(), companyId, status: 'open', severity, title: String(title).slice(0, 200),
    signalRefs: [{ kind: signalRef.kind, refId: signalRef.refId, addedAt: now }],
    correlationKeys: [...new Set(correlationKeys)],
    firstSignalAt: signalAt, lastSignalAt: signalAt, createdAt: now, updatedAt: now,
    acknowledgedBy: null, acknowledgedAt: null, resolvedBy: null, resolvedAt: null, resolutionNote: null,
    relatedIncidentId, notifiedAt: null, escalationNotifiedAt: null,
    assessmentState: 'pending', assessment: null,
  };
  store.incidents.push(row);
  if (store.incidents.length > MAX_INCIDENTS) {
    // Drop the oldest RESOLVED incident first; only drop the oldest outright if none resolved.
    const idx = store.incidents.findIndex((x) => x.status === 'resolved');
    store.incidents.splice(idx >= 0 ? idx : 0, 1);
  }
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
  return row;
}

function findIncidentBySignalRef(kind, refId) {
  return store.incidents.find((i) => i.signalRefs.some((r) => r.kind === kind && r.refId === refId)) || null;
}

function findActiveIncidentByKeys(companyId, keys, sinceMs) {
  const keySet = new Set(keys);
  return store.incidents
    .filter((i) => i.companyId === companyId && i.status !== 'resolved' && i.lastSignalAt >= sinceMs &&
      i.correlationKeys.some((k) => keySet.has(k)))
    .sort((a, b) => b.lastSignalAt - a.lastSignalAt)[0] || null;
}

function findRecentResolvedIncidentByKeys(companyId, keys) {
  const keySet = new Set(keys);
  return store.incidents
    .filter((i) => i.companyId === companyId && i.status === 'resolved' && i.correlationKeys.some((k) => keySet.has(k)))
    .sort((a, b) => b.resolvedAt - a.resolvedAt)[0] || null;
}

function attachSignalToIncident(id, { signalRef, severity, keys, signalAt }) {
  const i = store.incidents.find((x) => x.id === id);
  if (!i) return null;
  const wasCritical = i.severity === 'CRITICAL';
  i.signalRefs.push({ kind: signalRef.kind, refId: signalRef.refId, addedAt: Date.now() });
  i.correlationKeys = [...new Set([...i.correlationKeys, ...keys])];
  if ((SEVERITY_RANK[severity] || 0) > (SEVERITY_RANK[i.severity] || 0)) i.severity = severity;
  if (signalAt > i.lastSignalAt) i.lastSignalAt = signalAt;
  i.updatedAt = Date.now();
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
  return { incident: i, escalatedToCritical: !wasCritical && i.severity === 'CRITICAL' };
}

// Raise an incident's severity from a signal that is ALREADY attached — a later
// vendor export upgraded it. attachSignalToIncident can't be reused: the
// signalRef is already present and must not be duplicated. Monotonic by design:
// a vendor downgrade never lowers an incident, because other attached signals
// may still justify its rank. Resolved incidents are never re-ranked — an
// operator closed them, and a vendor status field must not undo that.
function raiseIncidentSeverity(id, severity) {
  const i = store.incidents.find((x) => x.id === id);
  if (!i || i.status === 'resolved') return null;
  if ((SEVERITY_RANK[severity] || 0) <= (SEVERITY_RANK[i.severity] || 0)) return null;
  const wasCritical = i.severity === 'CRITICAL';
  i.severity = severity;
  i.updatedAt = Date.now();
  scheduleSave(); // high-frequency writer — see scheduleSave() tradeoff comment
  return { incident: i, escalatedToCritical: !wasCritical && i.severity === 'CRITICAL' };
}

// Ids of unresolved incidents still awaiting assessment — used by the boot-time
// sweep to re-queue assessments lost to a restart (M13). Returns raw ids (not
// DTOs, no limit) so none are missed.
function listPendingAssessmentIncidents() {
  return store.incidents.filter((i) => i.status !== 'resolved' && i.assessmentState === 'pending').map((i) => i.id);
}

function listIncidents({ companyIds = null, statuses = ['open', 'acknowledged'], limit = 100 } = {}) {
  const companySet = companyIds ? new Set(companyIds) : null;
  const statusSet = new Set(statuses);
  return store.incidents
    .filter((i) => statusSet.has(i.status) && (!companySet || companySet.has(i.companyId)))
    .sort((a, b) => ((SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0)) || (b.lastSignalAt - a.lastSignalAt))
    .slice(0, limit)
    .map(_incidentToApi);
}

function getIncidentById(id) {
  return store.incidents.find((i) => i.id === id) || null;
}

function updateIncidentStatus(id, status, actor, note) {
  const i = store.incidents.find((x) => x.id === id);
  if (!i) return null;
  if (!INCIDENT_STATUSES.includes(status)) return 'invalid_transition';
  const ok = (i.status === 'open' && (status === 'acknowledged' || status === 'resolved')) ||
             (i.status === 'acknowledged' && status === 'resolved');
  if (!ok) return 'invalid_transition';
  const now = Date.now();
  i.status = status;
  if (status === 'acknowledged') { i.acknowledgedBy = actor; i.acknowledgedAt = now; }
  if (status === 'resolved') { i.resolvedBy = actor; i.resolvedAt = now; i.resolutionNote = typeof note === 'string' ? note.slice(0, 1000) : null; }
  i.updatedAt = now;
  save();
  return _incidentToApi(i);
}

function updateIncidentAssessment(id, { state, assessment = null, title = null }) {
  const i = store.incidents.find((x) => x.id === id);
  if (!i) return null;
  i.assessmentState = state;
  if (assessment) i.assessment = assessment;
  if (title) i.title = String(title).slice(0, 200);
  i.updatedAt = Date.now();
  save();
  return i;
}

function markIncidentNotified(id, field) {
  const i = store.incidents.find((x) => x.id === id);
  if (!i || (field !== 'notifiedAt' && field !== 'escalationNotifiedAt')) return null;
  i[field] = Date.now();
  save();
  return i;
}

// ── IR runbook templates (fleet-wide, operator doctrine) ─────────────────────

function _buildDefaultIrTemplates() {
  const now = Date.now();
  return DEFAULT_IR_TEMPLATES.map((t) => ({
    id: crypto.randomUUID(), name: t.name, incidentKindHint: t.incidentKindHint,
    phases: JSON.parse(JSON.stringify(t.phases)), isDefault: true, createdAt: now, updatedAt: now,
  }));
}

function listIrTemplates() { return [...store.irTemplates]; }
function getIrTemplateById(id) { return store.irTemplates.find((t) => t.id === id) || null; }

function createIrTemplate({ name, incidentKindHint, phases }) {
  const now = Date.now();
  const row = { id: crypto.randomUUID(), name, incidentKindHint, phases, isDefault: false, createdAt: now, updatedAt: now };
  store.irTemplates.push(row);
  save();
  return row;
}

function updateIrTemplate(id, patch) {
  const t = getIrTemplateById(id);
  if (!t) return null;
  if (patch.name !== undefined) t.name = patch.name;
  if (patch.incidentKindHint !== undefined) t.incidentKindHint = patch.incidentKindHint;
  if (patch.phases !== undefined) t.phases = patch.phases;
  t.updatedAt = Date.now();
  save();
  return t;
}

function deleteIrTemplate(id) {
  const t = getIrTemplateById(id);
  if (!t) return null;
  // Defaults and the last remaining template are delete-protected so activation
  // always has something to offer (and empty-collection === never-seeded holds).
  if (t.isDefault || store.irTemplates.length <= 1) return 'protected';
  store.irTemplates = store.irTemplates.filter((x) => x.id !== id);
  save();
  return t;
}

function resetDefaultIrTemplates() {
  store.irTemplates = [...store.irTemplates.filter((t) => !t.isDefault), ..._buildDefaultIrTemplates()];
  save();
  return listIrTemplates();
}

function _irTemplateToApi(t) {
  return { id: t.id, name: t.name, incidentKindHint: t.incidentKindHint, phases: t.phases, isDefault: t.isDefault, createdAt: t.createdAt, updatedAt: t.updatedAt };
}

// ── IR runbooks (company-scoped, one per incident, copy-on-activate) ─────────

function createIrRunbook({ companyId, incidentId, templateId, templateName, phases, actor }) {
  if (store.irRunbooks.some((r) => r.incidentId === incidentId)) return 'exists';
  const now = Date.now();
  const row = {
    id: crypto.randomUUID(), companyId, incidentId, templateId, templateName,
    activatedBy: actor, activatedAt: now,
    phases, status: 'active', completedAt: null, completedBy: null,
    popiaFlag: false, recommendations: '',
    narrative: { draft: null, approved: null, approvedBy: null, approvedAt: null, model: null },
    createdAt: now, updatedAt: now,
  };
  store.irRunbooks.push(row);
  save();
  return row;
}

function getIrRunbookById(id) { return store.irRunbooks.find((r) => r.id === id) || null; }
function getIrRunbookByIncident(incidentId) { return store.irRunbooks.find((r) => r.incidentId === incidentId) || null; }

// The step engine (security/ir/runbook.js) mutates the live row, then calls
// this to stamp + persist — mirrors how the SOC brain mutates incident rows.
function persistIrRunbook(id) {
  const r = getIrRunbookById(id);
  if (!r) return null;
  r.updatedAt = Date.now();
  save();
  return r;
}

function completeIrRunbook(id, actor) {
  const r = getIrRunbookById(id);
  if (!r) return null;
  r.status = 'completed';
  r.completedAt = Date.now();
  r.completedBy = actor;
  r.updatedAt = r.completedAt;
  save();
  return r;
}

function updateIrRunbookNarrative(id, { draft, approved, approvedBy, model }) {
  const r = getIrRunbookById(id);
  if (!r) return null;
  if (draft !== undefined) r.narrative.draft = draft;
  if (model !== undefined) r.narrative.model = model;
  if (approved !== undefined) {
    r.narrative.approved = approved;
    r.narrative.approvedBy = approvedBy ?? null;
    r.narrative.approvedAt = Date.now();
  }
  r.updatedAt = Date.now();
  save();
  return r;
}

function updateIrRunbookMeta(id, { popiaFlag, recommendations }) {
  const r = getIrRunbookById(id);
  if (!r) return null;
  if (popiaFlag !== undefined) r.popiaFlag = !!popiaFlag;
  if (recommendations !== undefined) r.recommendations = String(recommendations).slice(0, 4000);
  r.updatedAt = Date.now();
  save();
  return r;
}

// Explicit allowlist DTO (L1) — same rule as _edrAlertToApi/_trainingPackToApi:
// never blind-spread the stored row. Drops companyId (implied by the scoped
// route) and narrative.model (operational metadata); keeps narrative.draft so
// operators can review it before approving.
function _irRunbookToApi(r) {
  return {
    id: r.id, incidentId: r.incidentId, templateId: r.templateId, templateName: r.templateName,
    activatedBy: r.activatedBy, activatedAt: r.activatedAt,
    phases: r.phases, status: r.status, completedAt: r.completedAt, completedBy: r.completedBy,
    popiaFlag: r.popiaFlag, recommendations: r.recommendations,
    narrative: {
      draft: r.narrative.draft, approved: r.narrative.approved,
      approvedBy: r.narrative.approvedBy, approvedAt: r.narrative.approvedAt,
    },
    createdAt: r.createdAt, updatedAt: r.updatedAt,
  };
}

// ── Awareness-training modules (fleet-wide, curated doctrine) ────────────────

function _buildDefaultTrainingModules() {
  const now = Date.now();
  return DEFAULT_TRAINING_MODULES.map((m) => ({
    id: crypto.randomUUID(), slug: m.slug, title: m.title, summary: m.summary,
    sections: JSON.parse(JSON.stringify(m.sections)), isDefault: true, createdAt: now, updatedAt: now,
  }));
}

function listTrainingModules() { return [...store.trainingModules]; }
function getTrainingModuleById(id) { return store.trainingModules.find((m) => m.id === id) || null; }
function getTrainingModuleBySlug(slug) { return store.trainingModules.find((m) => m.slug === slug) || null; }

const MAX_TRAINING_MODULES = 30;

function createTrainingModule({ slug, title, summary, sections }) {
  if (getTrainingModuleBySlug(slug)) return 'slug_exists';
  if (store.trainingModules.length >= MAX_TRAINING_MODULES) return 'limit';
  const now = Date.now();
  const row = { id: crypto.randomUUID(), slug, title, summary, sections, isDefault: false, createdAt: now, updatedAt: now };
  store.trainingModules.push(row);
  save();
  return row;
}

function updateTrainingModule(id, patch) {
  const m = getTrainingModuleById(id);
  if (!m) return null;
  if (patch.slug !== undefined && patch.slug !== m.slug && getTrainingModuleBySlug(patch.slug)) return 'slug_exists';
  if (patch.slug !== undefined) m.slug = patch.slug;
  if (patch.title !== undefined) m.title = patch.title;
  if (patch.summary !== undefined) m.summary = patch.summary;
  if (patch.sections !== undefined) m.sections = patch.sections;
  m.updatedAt = Date.now();
  save();
  return m;
}

function deleteTrainingModule(id) {
  const m = getTrainingModuleById(id);
  if (!m) return null;
  // Defaults and the last remaining module are delete-protected so pack creation
  // always has something to offer (and empty-collection === never-seeded holds).
  if (m.isDefault || store.trainingModules.length <= 1) return 'protected';
  store.trainingModules = store.trainingModules.filter((x) => x.id !== id);
  save();
  return m;
}

function resetDefaultTrainingModules() {
  store.trainingModules = [...store.trainingModules.filter((m) => !m.isDefault), ..._buildDefaultTrainingModules()];
  save();
  return listTrainingModules();
}

function _trainingModuleToApi(m) {
  return { id: m.id, slug: m.slug, title: m.title, summary: m.summary, sections: m.sections, isDefault: m.isDefault, createdAt: m.createdAt, updatedAt: m.updatedAt };
}

// ── Awareness-training packs (company-scoped, copy-on-create snapshots) ──────

function createTrainingPack({ companyId, createdBy, modules, signalSnapshot }) {
  const now = Date.now();
  // Copy-on-create: callers may pass live store rows — clone so later module edits are never retroactive.
  const row = {
    id: crypto.randomUUID(), companyId, createdBy,
    modules: JSON.parse(JSON.stringify(modules)),
    signalSnapshot: JSON.parse(JSON.stringify(signalSnapshot)),
    narrative: { draft: null, approved: null, approvedBy: null, approvedAt: null, model: null },
    createdAt: now, updatedAt: now,
  };
  store.trainingPacks.push(row);
  save();
  return row;
}

function getTrainingPackById(id) { return store.trainingPacks.find((p) => p.id === id) || null; }

function listTrainingPacks(companyId) {
  return store.trainingPacks
    .filter((p) => p.companyId === companyId)
    .sort((a, b) => b.createdAt - a.createdAt);
}

function updateTrainingPackNarrative(id, { draft, model, approved, approvedBy }) {
  const p = getTrainingPackById(id);
  if (!p) return null;
  if (draft !== undefined) p.narrative.draft = draft;
  if (model !== undefined) p.narrative.model = model;
  if (approved !== undefined) {
    p.narrative.approved = approved;
    p.narrative.approvedBy = approvedBy ?? null;
    p.narrative.approvedAt = Date.now();
  }
  p.updatedAt = Date.now();
  save();
  return p;
}

// API DTO: companyId is implied by the scoped route; the LLM model label is
// operational metadata (same rule as _edrAlertToApi).
function _trainingPackToApi(p) {
  return {
    id: p.id, createdBy: p.createdBy, createdAt: p.createdAt, updatedAt: p.updatedAt,
    modules: p.modules, signalSnapshot: p.signalSnapshot,
    narrative: { draft: p.narrative.draft, approved: p.narrative.approved, approvedBy: p.narrative.approvedBy, approvedAt: p.narrative.approvedAt },
  };
}

// ── Awareness-training sessions (company-scoped delivery evidence) ───────────

function createTrainingSession({ companyId, packId, deliveredAt, topics, audienceCount, deliveredBy, notes }) {
  const row = {
    id: crypto.randomUUID(), companyId, packId: packId ?? null,
    deliveredAt, topics, audienceCount, deliveredBy, notes: notes ?? '',
    createdAt: Date.now(),
  };
  store.trainingSessions.push(row);
  save();
  return row;
}

function listTrainingSessions(companyId) {
  return store.trainingSessions
    .filter((s) => s.companyId === companyId)
    .sort((a, b) => (b.deliveredAt - a.deliveredAt) || (b.createdAt - a.createdAt));
}

function getTrainingSessionById(id) { return store.trainingSessions.find((s) => s.id === id) || null; }

function deleteTrainingSession(id) {
  const s = getTrainingSessionById(id);
  if (!s) return null;
  store.trainingSessions = store.trainingSessions.filter((x) => x.id !== id);
  save();
  return s;
}

function getLatestTrainingSession(companyId) {
  return listTrainingSessions(companyId)[0] || null;
}

function _trainingSessionToApi(s) {
  return { id: s.id, packId: s.packId, deliveredAt: s.deliveredAt, topics: s.topics, audienceCount: s.audienceCount, deliveredBy: s.deliveredBy, notes: s.notes, createdAt: s.createdAt };
}

// ── Agent-hosted scanning: scan profile, discovered subnets, last-scan status ──

const SCAN_CADENCES = ['off', 'daily', 'weekly'];
const SCAN_INTENSITIES = ['light', 'standard'];
const CIDR_RE = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;

function _isValidCidr(cidr) {
  if (typeof cidr !== 'string' || !CIDR_RE.test(cidr)) return false;
  const [ip, prefix] = cidr.split('/');
  if (ip.split('.').some((o) => Number(o) < 0 || Number(o) > 255)) return false;
  const p = Number(prefix);
  return p >= 0 && p <= 32;
}

function _defaultScanProfile() {
  return { enabled: false, approvedRanges: [], schedule: { cadence: 'off', hour: 2 }, intensity: 'light' };
}

function getScanProfile(companyId) {
  const row = store.scanProfiles[companyId];
  if (!row) return _defaultScanProfile();
  return { enabled: row.enabled, approvedRanges: [...row.approvedRanges], schedule: { ...row.schedule }, intensity: row.intensity };
}

// Merges `patch` onto the current profile and validates the RESULT (not just
// the patched fields) so a partial update can never leave a previously-valid
// profile in an invalid state. Throws on the first invalid field. `actor` is
// accepted for parity with other mutating helpers (route-layer audit logging)
// but is not part of the persisted scanProfile shape.
function updateScanProfile(companyId, patch = {}, actor) { // eslint-disable-line no-unused-vars
  const current = getScanProfile(companyId);
  const next = {
    enabled: patch.enabled !== undefined ? !!patch.enabled : current.enabled,
    approvedRanges: patch.approvedRanges !== undefined ? patch.approvedRanges : current.approvedRanges,
    schedule: {
      cadence: patch.schedule?.cadence !== undefined ? patch.schedule.cadence : current.schedule.cadence,
      hour: patch.schedule?.hour !== undefined ? patch.schedule.hour : current.schedule.hour,
    },
    intensity: patch.intensity !== undefined ? patch.intensity : current.intensity,
  };

  if (!Array.isArray(next.approvedRanges) || !next.approvedRanges.every(_isValidCidr)) {
    throw new Error('approvedRanges must be an array of valid CIDR strings');
  }
  if (!SCAN_CADENCES.includes(next.schedule.cadence)) {
    throw new Error(`schedule.cadence must be one of ${SCAN_CADENCES.join('/')}`);
  }
  if (!Number.isInteger(next.schedule.hour) || next.schedule.hour < 0 || next.schedule.hour > 23) {
    throw new Error('schedule.hour must be an integer 0-23');
  }
  if (!SCAN_INTENSITIES.includes(next.intensity)) {
    throw new Error(`intensity must be one of ${SCAN_INTENSITIES.join('/')}`);
  }

  store.scanProfiles[companyId] = next;
  save();
  return getScanProfile(companyId);
}

// Full replace of the subnets an agent (clientId) last reported — mirrors how
// setInstalledApps replaces a client's app inventory wholesale on each report.
function setDiscoveredSubnets(clientId, subnets) {
  const reportedAt = Date.now();
  store.discoveredSubnets[clientId] = (subnets || []).map((s) => ({
    cidr: s.cidr, ifaceName: s.ifaceName ?? null, ifaceDesc: s.ifaceDesc ?? null,
    ipCount: s.ipCount ?? 0, reportedAt,
  }));
  save();
  return store.discoveredSubnets[clientId];
}

// Company-scoped view: subnets are stored per-clientId, so resolve which
// clients belong to `companyId` the same way getRecentActions() does for
// actions — via store.clients — then flatten each client's reported subnets.
function getDiscoveredSubnets(companyId) {
  const clientIds = Object.values(store.clients)
    .filter((c) => c.companyId === companyId)
    .map((c) => c.id);
  const out = [];
  for (const clientId of clientIds) {
    for (const s of store.discoveredSubnets[clientId] || []) {
      out.push({ clientId, ...s });
    }
  }
  return out;
}

function setLastScanStatus(companyId, { clientId, status, detail, at }) {
  const row = { clientId, status, detail: detail ?? null, at: at ?? Date.now(), updatedAt: Date.now() };
  store.lastScanStatus[companyId] = row;
  save();
  return row;
}

function getLastScanStatus(companyId) {
  return store.lastScanStatus[companyId] || null;
}

// ── Tamper-evident audit chain ──────────────────────────────────────────────
const GENESIS_HASH = 'GENESIS';
const AUDIT_CHAIN_MAX = 5000; // retention cap; see _checkpointAuditChain

// Canonical (stable-key) JSON so the hash is deterministic regardless of key order.
function _canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(_canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + _canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value === undefined ? null : value);
}

function _hashEntry(entry) {
  const { hash, ...rest } = entry; // hash excluded from its own digest
  return crypto.createHash('sha256').update(_canonical(rest)).digest('hex');
}

function getAuditChain(limit) {
  if (!store.auditChain) store.auditChain = [];
  if (limit) return store.auditChain.slice(-limit);
  return store.auditChain;
}

function appendAuditEvent(type, actor, payload = {}) {
  // Normalize the payload to exactly the shape save() will persist BEFORE
  // hashing it. save() persists via JSON.stringify, which silently DROPS
  // undefined-valued keys — but _canonical() (used for hashing) serializes
  // `undefined` as `"key":null`. Without this normalization, a payload like
  // { companyId: undefined } hashes over `"companyId":null` at append time,
  // then after a restart (fresh load from the persisted JSON, which has no
  // companyId key at all) the recomputed hash differs and verifyAuditChain()
  // reports a false "chain broken". This exact bug corrupted 12 production
  // entries (seq 42-67, 2026-06-30), all from routes/actions.js writing
  // `companyId: req.user?.companyId` for admin session users (undefined);
  // repaired via scripts/repair-audit-chain.js. Round-tripping through
  // JSON.parse(JSON.stringify(...)) also converts Dates to ISO strings and
  // drops functions — that IS the persisted shape, which is the point: the
  // hash must cover exactly what will exist after reload, not what was
  // handed in.
  // Fail-open (like the save()/anchor-nudge paths below, and per the
  // audit-append-is-best-effort rule): a payload JSON.stringify can't
  // serialize (circular refs, BigInt) must not throw out of the append —
  // record a marker entry instead so the chain still advances.
  try {
    payload = payload == null ? {} : JSON.parse(JSON.stringify(payload));
  } catch (e) {
    console.warn('[audit] payload not JSON-serializable, recorded as _unserializable:', e.message);
    payload = { _unserializable: true, type: typeof payload };
  }
  if (!store.auditChain) store.auditChain = [];
  const prev = store.auditChain[store.auditChain.length - 1];
  const entry = {
    seq: prev ? prev.seq + 1 : 1,
    ts: new Date().toISOString(),
    type,
    actor: actor || 'system',
    payload,
    prevHash: prev ? prev.hash : GENESIS_HASH,
  };
  entry.hash = _hashEntry(entry);
  store.auditChain.push(entry);
  if (store.auditChain.length > AUDIT_CHAIN_MAX) _checkpointAuditChain();
  save();
  try { require('./auditAnchor.js').notifyAppend(); } catch { /* best-effort */ }
  return entry;
}

// Retention without breaking verifiability: drop the oldest half, replacing it
// with a single checkpoint entry whose payload records the dropped prefix's last hash.
function _checkpointAuditChain() {
  const half = Math.floor(store.auditChain.length / 2);
  const dropped = store.auditChain.slice(0, half);
  const lastDropped = dropped[dropped.length - 1];
  const checkpoint = {
    seq: lastDropped.seq,
    ts: new Date().toISOString(),
    type: 'checkpoint',
    actor: 'system',
    payload: { droppedThrough: lastDropped.seq, droppedHash: lastDropped.hash, droppedCount: dropped.length },
    prevHash: GENESIS_HASH,
  };
  checkpoint.hash = _hashEntry(checkpoint);
  const kept = store.auditChain.slice(half);
  store.auditChain = [checkpoint, ...kept];
  // Creation-time-only attestation trigger — the ONLY sanctioned automatic
  // path (a store-found checkpoint is never auto-attested; see auditAnchor.js).
  // Lives here (not in appendAuditEvent) so it covers both the real
  // >AUDIT_CHAIN_MAX trigger and the test-only _checkpointForTests() path.
  try { require('./auditAnchor.js').notifyCheckpoint(); } catch { /* best-effort */ }
}

function verifyAuditChain() {
  const chain = store.auditChain || [];
  let prevHash = GENESIS_HASH;
  for (const entry of chain) {
    // checkpoint is a side-marker; verify its own integrity then bridge to droppedHash
    if (entry.type === 'checkpoint') {
      if (_hashEntry(entry) !== entry.hash) return { ok: false, brokenAtSeq: entry.seq };
      prevHash = entry.payload.droppedHash;
      continue;
    }
    if (entry.prevHash !== prevHash) return { ok: false, brokenAtSeq: entry.seq };
    if (_hashEntry(entry) !== entry.hash) return { ok: false, brokenAtSeq: entry.seq };
    prevHash = entry.hash;
  }
  return { ok: true, brokenAtSeq: null };
}

// Repair audit entries whose CONTENT is intact but whose stored hash no
// longer matches it — the 2026-06-30 corruption: appendAuditEvent hashed a
// payload that included an undefined-valued key (canonicalized as `null`),
// but save()'s JSON.stringify silently DROPPED that key from what's actually
// persisted, so a reload recomputes a different hash. Repair = re-hash +
// re-link over the CURRENT (already-truncated) payload — it never alters
// payload/type/actor/ts/seq. Never NODE_ENV-gated (this is a real operational
// tool); apply-mode is inert unless invoked — no route calls it.
//
// Every return carries an explicit `ok` field: true on success paths (report
// or applied), false on refusals (with `reason`).
// Dry-run (default): read-only, returns a report, saves nothing.
// apply: mutates the in-memory chain from the first broken entry forward and
// cascades the re-link to the head, then asserts verifyAuditChain() is ok —
// if not, throws (the caller, e.g. the CLI, must restore its own backup).
// Also invalidates the local anchor cache for the re-hashed region (see the
// inline comment below). Does NOT call save() — the caller controls
// persistence.
function repairAuditChain({ apply = false } = {}) {
  const chain = store.auditChain || [];

  // Pass 1: walk exactly like verifyAuditChain (checkpoints bridge prevHash
  // via droppedHash and are checked only for their own self-hash integrity),
  // but collect EVERY broken entry instead of stopping at the first.
  let prevHash = GENESIS_HASH;
  let firstBrokenIndex = -1;
  let prevHashAtFirstBroken = null;
  const brokenSeqs = [];
  for (let i = 0; i < chain.length; i++) {
    const entry = chain[i];
    if (entry.type === 'checkpoint') {
      if (_hashEntry(entry) !== entry.hash) {
        if (firstBrokenIndex === -1) { firstBrokenIndex = i; prevHashAtFirstBroken = prevHash; }
        brokenSeqs.push(entry.seq);
      }
      prevHash = entry.payload.droppedHash;
      continue;
    }
    const broken = entry.prevHash !== prevHash || _hashEntry(entry) !== entry.hash;
    if (broken) {
      if (firstBrokenIndex === -1) { firstBrokenIndex = i; prevHashAtFirstBroken = prevHash; }
      brokenSeqs.push(entry.seq);
    }
    prevHash = entry.hash;
  }

  if (firstBrokenIndex === -1) {
    return { ok: true, brokenCount: 0, brokenSeqs: [], firstBrokenSeq: null, wouldRepair: false, applied: false };
  }

  // Refuse if a checkpoint sits at or after the first broken entry — its
  // droppedHash claim was computed against the (possibly-broken) pre-repair
  // chain, and mixing repair semantics with retention semantics is unsafe.
  // Prod has no checkpoint in the corruption window; keep this simple+safe.
  for (let i = firstBrokenIndex; i < chain.length; i++) {
    if (chain[i].type === 'checkpoint') {
      return { ok: false, reason: 'checkpoint in repair region' };
    }
  }

  const firstBrokenSeq = chain[firstBrokenIndex].seq;
  if (!apply) {
    return { ok: true, brokenCount: brokenSeqs.length, brokenSeqs, firstBrokenSeq, wouldRepair: true, applied: false };
  }

  // Apply: re-link + re-hash from the first broken entry forward. No
  // checkpoint sits in [firstBrokenIndex, chain.length) (refused above), so
  // this region is plain entries — no droppedHash bridging needed.
  let running = prevHashAtFirstBroken;
  for (let i = firstBrokenIndex; i < chain.length; i++) {
    const entry = chain[i];
    entry.prevHash = running;
    entry.hash = _hashEntry(entry);
    running = entry.hash;
  }

  const check = verifyAuditChain();
  if (!check.ok) {
    throw new Error(`repairAuditChain: post-repair verify still broken at seq ${check.brokenAtSeq} — aborting; caller must restore its backup`);
  }

  // Invalidate the LOCAL anchor cache for everything the repair re-hashed.
  // Anchors at seq >= firstBrokenSeq commit to PRE-repair hashes; the degraded
  // (PSR-unreachable) path of verifyAuditChainAnchored falls back to this
  // cache, so a stale anchor there would read as a permanent false "rewritten
  // prefix" tamper — permanent because the cache is append-only/deduped
  // (recordAuditAnchor never overwrites a seq) and cap-eviction only drops
  // entries at/below the checkpoint boundary. Anchors BELOW the first broken
  // seq commit to hashes the repair did not touch and remain valid.
  const anchorsBefore = (store.auditAnchors || []).length;
  store.auditAnchors = (store.auditAnchors || []).filter(a => a.seq < firstBrokenSeq);
  const droppedLocalAnchors = anchorsBefore - store.auditAnchors.length;

  // Same, defensively, for the cached checkpoint attestations: drop any whose
  // (droppedThrough, droppedHash) no longer matches a checkpoint actually in
  // the chain. A repair can't currently change a checkpoint (it refuses with
  // 'checkpoint in repair region'), so none can exist today — this just keeps
  // the cache consistent with the chain no matter what.
  const liveCheckpoints = new Set(chain
    .filter(e => e.type === 'checkpoint' && e.payload)
    .map(e => `${e.payload.droppedThrough}:${e.payload.droppedHash}`));
  const attsBefore = (store.auditCheckpointAttestations || []).length;
  store.auditCheckpointAttestations = (store.auditCheckpointAttestations || [])
    .filter(a => liveCheckpoints.has(`${a.droppedThrough}:${a.droppedHash}`));
  const droppedCheckpointAttestations = attsBefore - store.auditCheckpointAttestations.length;

  return {
    ok: true,
    brokenSeqs,
    repairedThroughSeq: chain[chain.length - 1].seq,
    droppedLocalAnchors,
    droppedCheckpointAttestations,
    applied: true,
  };
}

// ── Audit anchoring (evidence-grade via PSR) ────────────────────────────────
function getAuditHead() {
  const chain = store.auditChain || [];
  if (chain.length === 0) return null;
  const last = chain[chain.length - 1];
  return { seq: last.seq, hash: last.hash };
}

// Max droppedThrough across checkpoints (0 if none). Anchors at seq <= boundary
// are legitimately un-derivable from live entries (their originals were dropped),
// except a checkpoint's own droppedThrough seq, whose head hash is recorded.
function getCheckpointBoundary() {
  let b = 0;
  for (const e of (store.auditChain || [])) {
    if (e.type === 'checkpoint' && e.payload && typeof e.payload.droppedThrough === 'number') {
      if (e.payload.droppedThrough > b) b = e.payload.droppedThrough;
    }
  }
  return b;
}

// The chain head hash as of `seq`: a live entry's own hash IS the head hash at
// that point (each entry.hash chains over all prior). A checkpoint records the
// dropped prefix's final head as droppedHash at droppedThrough.
// ⚠ Retained for tests only — no production path uses this anymore.
// verifyAuditChainAnchored deliberately must NOT use it: it honors checkpoint
// droppedHash claims, which would reinstate the checkpoint map-poisoning vector
// that verify's live-entries-only map closed (see auditVerify.js chain-shape rule).
function computeHeadHashAt(seq) {
  for (const e of (store.auditChain || [])) {
    if (e.type === 'checkpoint') {
      if (e.payload && e.payload.droppedThrough === seq) return e.payload.droppedHash;
      continue;
    }
    if (e.seq === seq) return e.hash;
  }
  return null;
}

const AUDIT_ANCHORS_MAX = 1000;
function recordAuditAnchor(anchor) {
  if (!store.auditAnchors) store.auditAnchors = [];
  if (store.auditAnchors.some(a => a.seq === anchor.seq)) return; // dedup, append-only
  store.auditAnchors.push({
    seq: anchor.seq, headHash: anchor.headHash, ts: anchor.ts, psrSig: anchor.psrSig,
    keyId: anchor.keyId, anchoredAt: anchor.anchoredAt,
  });
  store.auditAnchors.sort((a, b) => a.seq - b.seq);
  // Cap, but never drop an anchor newer than the checkpoint boundary (needed to
  // detect truncation across the boundary).
  if (store.auditAnchors.length > AUDIT_ANCHORS_MAX) {
    const boundary = getCheckpointBoundary();
    const excess = store.auditAnchors.length - AUDIT_ANCHORS_MAX;
    const droppable = store.auditAnchors.filter(a => a.seq <= boundary);
    for (let i = 0; i < excess && i < droppable.length; i++) {
      const idx = store.auditAnchors.indexOf(droppable[i]);
      if (idx !== -1) store.auditAnchors.splice(idx, 1);
    }
  }
  save();
}

function getAuditAnchors(sinceSeq = 0) {
  return (store.auditAnchors || []).filter(a => a.seq > sinceSeq).sort((a, b) => a.seq - b.seq);
}

// ── Witnessed checkpoints (evidence-grade retention boundary via PSR) ───────
// The (single) retention checkpoint currently in the chain, or null.
function getCheckpointEntry() {
  for (const e of (store.auditChain || [])) {
    if (e.type === 'checkpoint' && e.payload
        && typeof e.payload.droppedThrough === 'number' && e.payload.droppedHash) {
      return { droppedThrough: e.payload.droppedThrough, droppedHash: e.payload.droppedHash };
    }
  }
  return null;
}

// Best-effort CACHE of PSR-signed checkpoint attestations. Not authoritative
// (a DB_KEY holder can delete but not forge entries — consumers signature-check).
const CHECKPOINT_ATTESTATIONS_MAX = 20;
function recordCheckpointAttestation(att) {
  if (!store.auditCheckpointAttestations) store.auditCheckpointAttestations = [];
  if (store.auditCheckpointAttestations.some(a =>
    a.droppedThrough === att.droppedThrough && a.droppedHash === att.droppedHash)) return;
  store.auditCheckpointAttestations.push({
    droppedThrough: att.droppedThrough, droppedHash: att.droppedHash,
    ts: att.ts, psrSig: att.psrSig, keyId: att.keyId, anchoredAt: att.anchoredAt,
  });
  while (store.auditCheckpointAttestations.length > CHECKPOINT_ATTESTATIONS_MAX) {
    store.auditCheckpointAttestations.shift();
  }
  save();
}
function getCheckpointAttestations() { return store.auditCheckpointAttestations || []; }

// Test helper (audit): force a checkpoint without 5000 appends. No-op below 2
// entries: `kept` must never be empty, or the NEXT append chains from the
// checkpoint's own hash while verify bridges via droppedHash — a false break.
function _checkpointForTests() {
  if (process.env.NODE_ENV !== 'test') throw new Error('test only');
  if ((store.auditChain || []).length >= 2) _checkpointAuditChain();
}

// ── Test-only helpers (used to reproduce audit-chain tamper scenarios) ───────
// Compute a valid self-hash for a crafted audit entry (mirrors _hashEntry).
function _hashAuditEntryForTests(entry) {
  if (process.env.NODE_ENV !== 'test') throw new Error('test only');
  return _hashEntry(entry);
}
// Replace the live audit chain wholesale (simulates a DB_KEY-holder rewrite).
function _setAuditChainForTests(chain) {
  if (process.env.NODE_ENV !== 'test') throw new Error('test only');
  store.auditChain = chain;
  save();
}
function _genesisForTests() {
  if (process.env.NODE_ENV !== 'test') throw new Error('test only');
  return GENESIS_HASH;
}

module.exports = {
  upsertClient,
  recordHeartbeat,
  recordBackupResult,
  getBackupState,
  updateClient,
  deleteClient,
  getClient,
  getAllClients,
  findClientByIpAndCompany,
  insertMetric,
  getLatestMetric,
  getMetricHistory,
  insertAlert,
  getAlertById,
  resolveAlert,
  findOpenServerAlert,
  findOpenDeviceAlert,
  findOpenDeviceAlertByDetail,
  countRecentDeviceAlerts,
  getDueReminderAlerts,
  touchAlertNotified,
  resolveServerAlert,
  touchServerAlert,
  touchServerAlertsForClient,
  sweepStaleServerAlerts,
  PSR_CATEGORIES,
  deleteAlert,
  getAlerts,
  getClientAlerts,
  createCompany,
  updateCompany,
  deleteCompany,
  getCompany,
  getCompanyByName,
  getAllCompanies,
  getCompanyForClient,
  getMergedThresholds,
  DEFAULT_THRESHOLDS,
  createUser,
  getUserByEmail,
  getUserById,
  updateUserMfa,
  addUserSigningKey,
  removeUserSigningKey,
  getUserSigningKeys,
  getAllOperatorKeys,
  getOperatorKeysForUser,
  createAgentToken,
  getAgentTokenByHash,
  revokeAgentToken,
  touchAgentToken,
  getAgentTokensForClient,
  createOrchestratorToken,
  getOrchestratorTokenByHash,
  revokeOrchestratorToken,
  touchOrchestratorToken,
  listOrchestratorTokens,
  getOrchestratorTokensForCompany,
  createEnrollmentCode,
  getEnrollmentCodeByHash,
  listEnrollmentCodes,
  consumeEnrollmentCodeUse,
  revokeEnrollmentCode,
  addTombstone,
  getTombstoneForClient,
  getTombstoneForCompanyName,
  getTombstoneForCompanyId,
  listTombstones,
  removeTombstone,
  updateTombstoneWarnings,
  purgeClientData,
  insertAction,
  getActionById,
  updateActionResult,
  getRecentActions,
  deleteActions,
  setInstalledApps,
  getInstalledApps,
  getAggregatedInstalledApps,
  getDispatchHalt,
  setDispatchHalt,
  createSecurityScanWithFindings,
  getLatestScanFindings,
  getSecurityScan,
  listSecurityScans,
  updateSecurityFindingStatus,
  securityFindingById,
  createEmailEvents,
  listEmailEvents,
  listEmailEventsRaw,
  listNotableEmailEvents,
  getEmailEventStats,
  getEmailEventById,
  markEmailEventReviewed,
  _emailEventToApi,
  createEdrAlerts,
  updateEdrAlertByExternalId,
  setEdrAlertTriage,
  listEdrAlerts,
  listEdrAlertsRaw,
  getEdrAlertById,
  markEdrAlertReviewed,
  _edrAlertToApi,
  createIncident,
  findIncidentBySignalRef,
  findActiveIncidentByKeys,
  findRecentResolvedIncidentByKeys,
  attachSignalToIncident,
  raiseIncidentSeverity,
  listIncidents,
  listPendingAssessmentIncidents,
  getIncidentById,
  updateIncidentStatus,
  updateIncidentAssessment,
  markIncidentNotified,
  _incidentToApi,
  listIrTemplates,
  getIrTemplateById,
  createIrTemplate,
  updateIrTemplate,
  deleteIrTemplate,
  resetDefaultIrTemplates,
  _irTemplateToApi,
  createIrRunbook,
  getIrRunbookById,
  getIrRunbookByIncident,
  persistIrRunbook,
  completeIrRunbook,
  updateIrRunbookNarrative,
  updateIrRunbookMeta,
  _irRunbookToApi,
  listTrainingModules,
  getTrainingModuleById,
  getTrainingModuleBySlug,
  createTrainingModule,
  updateTrainingModule,
  deleteTrainingModule,
  resetDefaultTrainingModules,
  _trainingModuleToApi,
  createTrainingPack,
  getTrainingPackById,
  listTrainingPacks,
  updateTrainingPackNarrative,
  _trainingPackToApi,
  createTrainingSession,
  listTrainingSessions,
  getTrainingSessionById,
  deleteTrainingSession,
  getLatestTrainingSession,
  _trainingSessionToApi,
  getComplianceAttestation,
  upsertComplianceAttestation,
  getScanProfile,
  updateScanProfile,
  setDiscoveredSubnets,
  getDiscoveredSubnets,
  setLastScanStatus,
  getLastScanStatus,
  appendAuditEvent,
  verifyAuditChain,
  repairAuditChain,
  getAuditChain,
  getAuditHead,
  getCheckpointBoundary,
  computeHeadHashAt,
  recordAuditAnchor,
  getAuditAnchors,
  getCheckpointEntry,
  recordCheckpointAttestation,
  getCheckpointAttestations,
  _checkpointForTests,
  _hashAuditEntryForTests,
  _setAuditChainForTests,
  _genesisForTests,
  _checkpointAuditChain,
  _resetForTests,
  hasLoadFailed,
  getKeyStrengthError,
  save,
  flush,
  runRetention,
  getLastRetentionRunAt,
};
