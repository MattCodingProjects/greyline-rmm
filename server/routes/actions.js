const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const { validateActionPayload } = require('../middleware/validateActionPayload.js');
const socketEmit = require('../socketEmit.js');
const { check: checkLimit } = require('../middleware/perClientActionLimiter.js');
const REGISTERED_APPS = require('../data/registeredApps.js');
const { resolveHalt } = require('../dispatchHalt.js');
const { getImpact, ACTION_META } = require('../data/actionMeta.js');
const provenance = require('../provenance.js');
const { allowedClientIds } = require('../middleware/scope.js');
const replayGuard = require('../replayGuard.js');
const { requireScope } = require('../middleware/routePolicy.js');

// Authorize a caller to act on a specific device. The monitor — not the caller —
// decides scope: orchestrator (service) tokens are bound to one companyId;
// session users are global if role==='admin', else scoped to their companyIds.
// Returns { ok: true } or { ok: false, code, error }.
function assertCanActOn(user, client) {
  if (!client) return { ok: false, code: 404, error: 'Client not found' };
  if (user?.role === 'orchestrator') {
    return client.companyId === user.companyId
      ? { ok: true }
      : { ok: false, code: 403, error: 'forbidden: device not in tenant scope' };
  }
  if (user?.role === 'admin') return { ok: true };
  if (Array.isArray(user?.companyIds) && user.companyIds.includes(client.companyId)) return { ok: true };
  return { ok: false, code: 403, error: 'forbidden: device not in your companies' };
}

const VALID_TYPES = [
  'kill_process', 'restart_service', 'reboot', 'list_processes', 'list_installed_apps', 'diagnose',
  'disk_usage', 'network_diagnostic', 'flush_dns', 'restart_wifi',
  'restart_app', 'clear_app_cache', 'update_app', 'update_all',
  'empty_trash', 'clear_system_caches',
  'reset_printing_system', 'restart_audio',
  'server_diagnostics', 'disk_cleanup', 'restart_service_tree', 'recycle_app_pool', 'iisreset',
  'backup_run', 'backup_check',
  'backup_snapshots', 'backup_test_restore', 'backup_restore',
  'isolate_host', 'release_host', 'kill_encryptor',
  'backup_restore_in_place', 'ransomware_rescan', 'ransomware_rebaseline',
];
const TIMEOUT_MS = Number(process.env.ACTION_TIMEOUT_MS) || 60000;

// SP-4 Wave C replay defense for PSR-signed actions. issuedAt is part of the
// signed envelope, so these bounds can't be forged without the PSR key.
const PROVENANCE_MAX_AGE_MS = Number(process.env.PROVENANCE_MAX_AGE_MS) || 600000; // 10 min, matches agent staleness window
const PROVENANCE_FUTURE_SKEW_MS = Number(process.env.PROVENANCE_FUTURE_SKEW_MS) || 60000; // tolerate ~1 min clock skew

// Pending actions awaiting an agent's action_result.
// Shape: { actionId: { clientId, timer, resolve? } }
// `resolve` is set when the caller asked to wait synchronously (body.wait === true);
// handleResult() calls it with the actual agent result so the POST handler can return inline.
const _pending = {};

// A wait:true request holds an HTTP connection open up to TIMEOUT_MS. Without a
// ceiling, an authenticated caller could open many concurrent holds and exhaust
// connection/timer slots (Slowloris-style). Cap the number of simultaneous holds;
// excess wait:true requests get 503 (they can retry, or dispatch async).
const MAX_CONCURRENT_WAIT = (() => {
  const n = parseInt(process.env.ACTION_MAX_CONCURRENT_WAIT, 10);
  return Number.isInteger(n) && n > 0 ? n : 50;
})();
let _activeWaits = 0;

router.post('/', requireScope({ access: 'orchestrator', role: 'any', mfa: 'required' }), async (req, res) => {
  const { clientId, type, payload, wait } = req.body;
  if (!clientId || !type) return res.status(400).json({ error: 'clientId and type required' });
  if (!VALID_TYPES.includes(type)) return res.status(400).json({ error: `Invalid type. Must be: ${VALID_TYPES.join(', ')}` });

  const v = validateActionPayload(type, payload || {});
  if (!v.ok) return res.status(400).json({ error: v.error });

  const client = db.getClient(clientId);
  const authz = assertCanActOn(req.user, client);
  if (!authz.ok) {
    audit.log(req, 'action.denied', `clientId=${clientId} type=${type} reason=${authz.error}`);
    console.warn(`[security] action denied: user=${req.user?.id} clientId=${clientId} type=${type} reason=${authz.error}`);
    return res.status(authz.code).json({ error: authz.error });
  }
  if (client.status !== 'online') return res.status(409).json({ error: 'Client is offline' });

  // Reject a sync hold when the concurrent-wait ceiling is reached, BEFORE we
  // dispatch — so we never fire an action the caller won't wait for. (Checked
  // here with no intervening await, so the counter read is race-free.)
  if (wait === true && _activeWaits >= MAX_CONCURRENT_WAIT) {
    return res.status(503).set('Retry-After', '5').json({ error: 'server busy: too many concurrent synchronous actions, retry shortly' });
  }

  // Rate-limit AFTER existence + authz so an attacker streaming random/unauthorized
  // clientIds can't allocate unbounded limiter buckets (memory-exhaustion DoS).
  const lim = checkLimit(clientId, type);
  if (!lim.ok) {
    return res.status(429).set('Retry-After', String(lim.retryAfterSeconds)).json({
      error: `rate limit: ${lim.cap.max} ${type} per ${Math.round(lim.cap.windowMs / 60000)}min per client`,
      retryAfterSeconds: lim.retryAfterSeconds,
    });
  }

  const halt = resolveHalt(client, type);
  if (halt.halted) {
    audit.log(req, 'action.halted', `clientId=${clientId} type=${type} scope=${halt.scope}`);
    db.appendAuditEvent('action_blocked', req.user?.email || req.user?.id || 'unknown', { clientId, type, scope: halt.scope });
    return res.status(503).json({ error: 'dispatch halted', scope: halt.scope });
  }

  // Unsigned dispatch to an enforce-required device is a configuration/UX error —
  // pre-reject with a helpful hint. NOT a security boundary (the agent gate is);
  // a compromised monitor could skip this. PSR/operator actions carry provenance.
  if (client.operatorEnforce && !req.body.provenance) {
    return res.status(400).json({ error: 'device requires a signed action — enroll your browser at /account/security' });
  }

  // Signed provenance. PSR (autonomous) and operator (human) actions arrive
  // pre-signed and pre-actionId'd; verify before dispatching and record the sig.
  const prov = req.body.provenance;
  let provAudit;
  const isPsr = prov && prov.signer === 'psr';
  const isOperator = prov && prov.signer === 'operator';
  const isChatbot = prov && prov.signer === 'chatbot';
  if (isPsr || isOperator || isChatbot) {
    const env = { actionId: req.body.actionId, clientId, type, payload: payload || {}, issuedAt: prov.issuedAt, keyId: prov.keyId };
    const sigOk = isPsr
      ? provenance.verify(env, prov.sig, prov.keyId)
      : isChatbot
        ? provenance.verifyWithKeys(env, prov.sig, prov.keyId, provenance.currentChatbotKeys())
        // Operator: verify against ONLY the session user's own enrolled keys, so the
        // recorded signer userId is cryptographically the actual signer (non-repudiation)
        // — not merely "some enrolled operator". The agent still uses the global set.
        : provenance.verifyWithKeys(env, prov.sig, prov.keyId, db.getOperatorKeysForUser(req.user?.id));
    if (!req.body.actionId || !sigOk) {
      db.appendAuditEvent('action_provenance_invalid', prov.signer, { clientId, type, keyId: prov.keyId });
      return res.status(403).json({ error: 'provenance_invalid' });
    }
    // Wave C: reject stale / future-dated signed actions (replay bound).
    const issuedAt = Number(prov.issuedAt);
    const now = Date.now();
    if (!Number.isFinite(issuedAt) || now - issuedAt > PROVENANCE_MAX_AGE_MS || issuedAt - now > PROVENANCE_FUTURE_SKEW_MS) {
      db.appendAuditEvent('action_provenance_stale', prov.signer, { clientId, type, keyId: prov.keyId, issuedAt: prov.issuedAt });
      return res.status(403).json({ error: 'provenance_stale' });
    }
    // Wave C: reject replay of an actionId we've already dispatched. Checked
    // against BOTH the action history AND an independent nonce cache, so a
    // still-fresh actionId evicted from history under high volume is still caught.
    if (db.getActionById(req.body.actionId) || replayGuard.seenBefore(req.body.actionId)) {
      db.appendAuditEvent('action_provenance_replay', prov.signer, { clientId, type, keyId: prov.keyId, actionId: req.body.actionId });
      return res.status(409).json({ error: 'provenance_replay' });
    }
    replayGuard.record(req.body.actionId, issuedAt);
    replayGuard.prune(now, PROVENANCE_MAX_AGE_MS);
    provAudit = isPsr
      ? { signer: 'psr', keyId: prov.keyId, sig: prov.sig }
      : isChatbot
        ? { signer: 'chatbot', keyId: prov.keyId, sig: prov.sig }
        : { signer: 'operator', userId: req.user?.id, keyId: prov.keyId, sig: prov.sig };
  } else {
    provAudit = { signer: req.user?.email || req.user?.id || 'unknown' };
  }

  const actionId = (isPsr || isOperator || isChatbot) ? req.body.actionId : crypto.randomUUID();
  const timestamp = Date.now();

  // Persist the dispatch so we can query history later. Result fields are filled
  // in by handleResult() when the agent reports back (or by the timeout path).
  db.insertAction({
    id: actionId,
    clientId,
    type,
    payload: payload || {},
    dispatchedAt: timestamp,
    dispatchedBy: provAudit.signer,
    status: 'pending',
    impact: getImpact(type),
  });
  db.appendAuditEvent('action_dispatched', provAudit.signer, {
    actionId, clientId, type, impact: getImpact(type),
    // Omit companyId/tokenId entirely when absent (e.g. admin session users)
    // rather than writing them as undefined — db.appendAuditEvent now
    // sanitizes undefined-valued keys defensively too, but doing it here
    // keeps the payload's true shape visible at the call site.
    ...(req.user?.companyId != null ? { companyId: req.user.companyId } : {}),
    ...(req.user?.tokenId != null ? { tokenId: req.user.tokenId } : {}),
    ...provAudit,
  });

  // Send to agent — relay provenance unchanged so the agent can verify it (SP-4 Wave B).
  req.io.to(`agent:${clientId}`).emit('remote_action', { actionId, type, payload: payload || {}, provenance: prov || undefined });
  audit.log(req, 'remote_action', `type=${type} clientId=${clientId} actionId=${actionId} wait=${wait === true}`);

  // SYNC mode: caller wants the actual result inline.
  if (wait === true) {
    _activeWaits++;
    const resultPromise = new Promise((resolve) => {
      _pending[actionId] = {
        clientId,
        resolve,
        timer: setTimeout(() => {
          if (_pending[actionId]) {
            delete _pending[actionId];
            db.updateActionResult(actionId, {
              status: 'timeout', stdout: '', stderr: 'Action timed out after 60 seconds',
              exitCode: -1, completedAt: Date.now(),
            });
            db.appendAuditEvent('action_result', 'server', { actionId, clientId, status: 'timeout' });
            resolve({
              actionId, clientId, status: 'timeout',
              stdout: '', stderr: 'Action timed out after 60 seconds', exitCode: -1,
            });
            socketEmit.emitForClient(req.io, 'action_result', clientId, {
              actionId, clientId, status: 'timeout',
              stdout: '', stderr: 'Action timed out after 60 seconds', exitCode: -1,
            });
          }
        }, TIMEOUT_MS),
      };
    });
    let result;
    try {
      result = await resultPromise;
    } finally {
      _activeWaits--;
    }
    return res.json({ actionId, status: result.status, stdout: result.stdout || '', stderr: result.stderr || '', exitCode: result.exitCode, timestamp });
  }

  // ASYNC mode (default, backwards-compatible): return immediately, result arrives via socket.
  _pending[actionId] = {
    clientId,
    timer: setTimeout(() => {
      delete _pending[actionId];
      db.updateActionResult(actionId, {
        status: 'timeout', stdout: '', stderr: 'Action timed out after 60 seconds',
        exitCode: -1, completedAt: Date.now(),
      });
      db.appendAuditEvent('action_result', 'server', { actionId, clientId, status: 'timeout' });
      socketEmit.emitForClient(req.io, 'action_result', clientId, {
        actionId, clientId, status: 'timeout',
        stdout: '', stderr: 'Action timed out after 60 seconds', exitCode: -1,
      });
    }, TIMEOUT_MS),
  };
  res.json({ actionId, status: 'sent', timestamp });
});

// POST /api/actions/batch-delete
// Body: { ids: string[] }. Max 200 ids per call. Session-auth only.
router.post('/batch-delete', requireScope({ access: 'session', role: 'any', mfa: 'required' }), (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids required (non-empty array)' });
  }
  if (ids.length > 200) {
    return res.status(400).json({ error: 'max 200 ids per call' });
  }
  // Scope: a company-scoped operator may only delete rows for their own devices.
  // Out-of-scope ids are silently skipped (not 403) so we don't leak which ids
  // belong to another tenant. Admins (allowed === null) delete unrestricted.
  const allowed = allowedClientIds(req.user);
  const deletableIds = allowed === null
    ? ids
    : ids.filter(id => {
        const a = db.getActionById(id);
        return a && allowed.has(a.clientId);
      });
  const deleted = db.deleteActions(deletableIds);
  audit.log(req, 'actions.delete', `count=${deleted}`);
  res.json({ deleted });
});

// GET /api/actions/registered-apps
// Curated app list for the dashboard's clear_app_cache / update_app pickers.
router.get('/registered-apps', requireScope({ access: 'session', role: 'any', mfa: 'required' }), (req, res) => {
  res.json(REGISTERED_APPS);
});

// GET /api/actions/meta
// Per-action-type safety metadata (blast radius, reversibility).
router.get('/meta', requireScope({ access: 'session', role: 'any', mfa: 'required' }), (req, res) => {
  res.json(ACTION_META);
});

// GET /api/actions/recent
// Query params (all optional, all AND-combine):
//   companyId — filter to actions on clients belonging to this company
//   clientId  — filter to actions on a single client (takes precedence over companyId)
//   status    — pending | success | failed | timeout
//   type      — one of the canonical action types
//   since     — epoch ms; rows with dispatchedAt >= since
//   q         — case-insensitive substring against type + payload + stderr
//   limit     — max records, default 20, hard-capped at 200 by db.getRecentActions
router.get('/recent', requireScope({ access: 'orchestrator', role: 'any', mfa: 'required', scope: { resource: 'client', list: true } }), (req, res) => {
  const { companyId, clientId, status, type, since, q, limit } = req.query;
  // Authorization scope: admins get null (unrestricted); a per-tenant orchestrator
  // bearer or a company-scoped operator only ever sees their own devices' rows,
  // regardless of the companyId/clientId they ask for.
  const allowed = req.allowedClientIds;
  const actions = db.getRecentActions({ companyId, clientId, status, type, since, q, limit, allowedClientIds: allowed });
  res.json(actions);
});

// Called by index.js when agent sends action_result.
// Clears the pending timer; if a sync caller is waiting, resolves their Promise with the result.
// `socketClientId` (when provided) is the authenticated clientId of the reporting
// socket; the result is rejected unless it matches the action's own clientId, so
// one agent can't write results onto another device's action. Returns true if the
// result was accepted, false if rejected (unknown actionId or ownership mismatch).
function handleResult(data, socketClientId) {
  const { actionId } = data;
  if (!actionId) return false;

  // Ownership check against the persisted dispatch record (survives a server
  // restart that wiped _pending). When the caller supplies the reporting
  // socket's clientId, the action must exist AND belong to that client; an
  // unknown actionId or cross-device report is rejected.
  if (socketClientId !== undefined) {
    const record = db.getActionById(actionId);
    if (!record || record.clientId !== socketClientId) {
      console.warn(`[security] action_result rejected: socketClientId=${socketClientId} actionId=${actionId} (not owner)`);
      return false;
    }
  }

  // Immutability: the first result for an action wins. A resolved action must not
  // be re-written — this blocks a rogue/duplicate socket from overwriting a genuine
  // result (masking a failure / fabricating success) or injecting additional
  // falsely-attributed entries into the audit chain. Idempotent for a legitimate
  // agent retry of the same result (a no-op that returns false).
  const prior = db.getActionById(actionId);
  if (prior && prior.status && prior.status !== 'pending') {
    return false;
  }

  // Update the persisted record even if there's no pending entry — the result
  // might arrive after a server restart that wiped _pending but the record is
  // still in the DB.
  const action = db.updateActionResult(actionId, {
    status: data.status,
    stdout: data.stdout || '',
    stderr: data.stderr || '',
    exitCode: data.exitCode,
    completedAt: Date.now(),
    ...(data.pre_state !== undefined ? { preState: data.pre_state } : {}),
    ...(data.reverse_action !== undefined ? { reverseAction: data.reverse_action } : {}),
  });
  db.appendAuditEvent('action_result', 'agent', { actionId, clientId: action?.clientId, status: data.status });

  // Ingest installed-app inventory on successful list_installed_apps results
  if (action && action.type === 'list_installed_apps' && data.status === 'success') {
    try {
      const apps = JSON.parse(data.stdout || '[]');
      if (Array.isArray(apps)) {
        db.setInstalledApps(action.clientId, apps, Date.now());
      }
    } catch (_) { /* malformed JSON — skip persist */ }
  }

  const pending = _pending[actionId];
  if (!pending) return true;
  clearTimeout(pending.timer);
  delete _pending[actionId];
  if (pending.resolve) {
    pending.resolve(data);
  }
  return true;
}

// Register a pending-wait for an INTERNALLY dispatched action (the decommission
// stop). Resolves with the agent's result, or null on timeout. Unlike the
// route's own wait path, a timeout here writes nothing — the caller records the
// outcome (and the client's action rows are about to be purged anyway).
function waitForResult(actionId, clientId, timeoutMs) {
  return new Promise((resolve) => {
    _pending[actionId] = {
      clientId,
      resolve,
      timer: setTimeout(() => {
        if (_pending[actionId]) {
          delete _pending[actionId];
          resolve(null);
        }
      }, timeoutMs),
    };
  });
}

module.exports = router;
module.exports.VALID_TYPES = VALID_TYPES;  // exported so actionMeta parity is testable
module.exports.handleResult = handleResult;
module.exports.waitForResult = waitForResult;
module.exports.assertCanActOn = assertCanActOn;
