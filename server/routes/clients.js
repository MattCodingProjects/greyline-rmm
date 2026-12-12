const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const socketEmit = require('../socketEmit.js');
const { getBackupSecrets } = require('../backupSecrets.js');
const { requireScope } = require('../middleware/routePolicy.js');
const decommission = require('../decommission.js');

// Watched-service name charset. Must match the agent's _SERVICE_NAME_RE in
// client-agent/server_health_monitor.py, which is itself a strict subset of the
// agent's restart_service validator (_SAFE_NAME in action_handler.py — no spaces).
// Enforcing it here gives the operator immediate 400 feedback instead of silently
// accepting a name the agent would refuse to watch or restart. First char must be
// alphanumeric (blocks leading-dash argv injection into systemctl/launchctl).
const WATCHED_SERVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// Drive-letter / relative path charset for backup sources, Windows-first (SP-1).
// Leading char must be alphanumeric (blocks leading-dash/backslash argv injection),
// so UNC paths (\\server\share) and POSIX-absolute paths (/home/...) are intentionally
// NOT accepted in v1 — operators enter drive-rooted paths (C:/Users, D:\data).
const BACKUP_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9 ._:/\\-]{0,259}$/;

// Strip control characters and enforce max length on a string field
function sanitizeString(value, maxLength) {
  if (typeof value !== 'string') return undefined;
  // Remove control characters (non-printable ASCII)
  return value.replace(/[\x00-\x1F\x7F]/g, '').slice(0, maxLength);
}

// `existingAutoIRProfile` is the client's currently-stored autoIRProfile, used
// only to keep the sticky restore-autonomy fields alive across a partial PATCH
// (see the autoIRProfile branch below). Omitting it preserves the original
// single-argument behaviour exactly.
function validatePatch(body, existingAutoIRProfile) {
  const allowed = {};
  if (body.name !== undefined) {
    const v = sanitizeString(body.name, 128);
    if (v === '') return { error: 'name cannot be empty' };
    allowed.name = v;
  }
  if (body.company !== undefined) {
    allowed.company = sanitizeString(body.company, 128);
  }
  if (body.notes !== undefined) {
    allowed.notes = sanitizeString(body.notes, 4096);
  }
  if (body.companyId !== undefined) {
    allowed.companyId = body.companyId;
  }
  if (body.serverProfile !== undefined) {
    const sp = body.serverProfile;
    if (sp === null) {
      allowed.serverProfile = null;
    } else if (typeof sp !== 'object' || Array.isArray(sp)) {
      return { error: 'serverProfile must be an object or null' };
    } else {
      const ws = sp.watchedServices === undefined ? [] : sp.watchedServices;
      if (!Array.isArray(ws) || ws.length > 50) {
        return { error: 'watchedServices must be an array of at most 50 service names' };
      }
      const services = [];
      for (const s of ws) {
        const v = (sanitizeString(s, 64) || '').trim();
        if (!v) return { error: 'watchedServices entries must be non-empty strings' };
        if (!WATCHED_SERVICE_NAME_RE.test(v)) {
          return { error: 'watchedServices entries must start alphanumeric and contain only letters, digits, dot, underscore, or hyphen' };
        }
        services.push(v);
      }
      allowed.serverProfile = {
        isServer: Boolean(sp.isServer),
        watchedServices: services,
        eventLogScan: sp.eventLogScan === undefined ? true : Boolean(sp.eventLogScan),
        rebootCheck: sp.rebootCheck === undefined ? true : Boolean(sp.rebootCheck),
      };
    }
  }
  if (body.backupProfile !== undefined) {
    const bp = body.backupProfile;
    if (bp === null) {
      allowed.backupProfile = null;
    } else if (typeof bp !== 'object' || Array.isArray(bp)) {
      return { error: 'backupProfile must be an object or null' };
    } else {
      if (bp.level !== undefined && bp.level !== 'data') {
        return { error: "backupProfile.level must be 'data' (image is not yet supported)" };
      }
      const rawPaths = bp.paths === undefined ? [] : bp.paths;
      if (!Array.isArray(rawPaths) || rawPaths.length > 100) {
        return { error: 'backupProfile.paths must be an array of at most 100 paths' };
      }
      const paths = [];
      for (const p of rawPaths) {
        if (typeof p !== 'string') return { error: 'backupProfile.paths entries must be non-empty strings' };
        // Reject control characters before sanitization so they are never silently stripped.
        if (/[\x00-\x1F\x7F]/.test(p)) return { error: 'backupProfile.paths entries contain invalid characters' };
        const v = p.trim().slice(0, 260);
        if (!v) return { error: 'backupProfile.paths entries must be non-empty strings' };
        if (!BACKUP_PATH_RE.test(v)) return { error: 'backupProfile.paths entries contain invalid characters' };
        if (/(^|[\\/])\.\.([\\/]|$)/.test(v)) {
          return { error: 'backupProfile.paths entries must not contain ".." segments' };
        }
        paths.push(v);
      }
      const r = (bp.retention && typeof bp.retention === 'object') ? bp.retention : {};
      const intOr = (val, def) => (Number.isInteger(val) && val >= 0 && val <= 3650 ? val : def);
      const sched = (typeof bp.schedule === 'string' && bp.schedule.trim()) ? sanitizeString(bp.schedule, 32).trim() : 'daily';
      allowed.backupProfile = {
        enabled: Boolean(bp.enabled),
        level: 'data',
        paths,
        schedule: sched,
        retention: { daily: intOr(r.daily, 30), weekly: intOr(r.weekly, 12), monthly: intOr(r.monthly, 12) },
        repoId: sanitizeString(bp.repoId, 128) || '',
      };
    }
  }
  if (body.ransomwareProfile !== undefined) {
    const rp = body.ransomwareProfile;
    if (rp === null) {
      allowed.ransomwareProfile = null;
    } else if (typeof rp !== 'object' || Array.isArray(rp)) {
      return { error: 'ransomwareProfile must be an object or null' };
    } else {
      const rawPaths = rp.paths === undefined ? [] : rp.paths;
      if (!Array.isArray(rawPaths) || rawPaths.length > 100) {
        return { error: 'ransomwareProfile.paths must be an array of at most 100 paths' };
      }
      const paths = [];
      for (const p of rawPaths) {
        if (typeof p !== 'string') return { error: 'ransomwareProfile.paths entries must be non-empty strings' };
        // Reject control characters before sanitization so they are never silently stripped.
        if (/[\x00-\x1F\x7F]/.test(p)) return { error: 'ransomwareProfile.paths entries contain invalid characters' };
        const v = (sanitizeString(p, 260) || '').trim();
        if (!v) return { error: 'ransomwareProfile.paths entries must be non-empty strings' };
        if (!BACKUP_PATH_RE.test(v)) return { error: 'ransomwareProfile.paths entries contain invalid characters' };
        if (/(^|[\\/])\.\.([\\/]|$)/.test(v)) return { error: 'ransomwareProfile.paths entries must not contain ".." segments' };
        paths.push(v);
      }
      const t = rp.threshold;
      allowed.ransomwareProfile = {
        enabled: rp.enabled === undefined ? true : Boolean(rp.enabled),
        paths,
        threshold: (Number.isInteger(t) && t > 0 && t <= 100000) ? t : 50,
      };
    }
  }
  if (body.operatorEnforce !== undefined) {
    const want = Boolean(body.operatorEnforce);
    if (want && db.getAllOperatorKeys().length === 0) {
      return { error: 'cannot enable operatorEnforce: no operator signing keys enrolled' };
    }
    allowed.operatorEnforce = want;
  }
  if (body.autoIRProfile !== undefined) {
    const a = body.autoIRProfile;
    if (a === null) {
      allowed.autoIRProfile = null;
    } else if (typeof a === 'object' && !Array.isArray(a)) {
      allowed.autoIRProfile = {
        enabled: Boolean(a.enabled),
        killEncryptor: a.killEncryptor === undefined ? true : Boolean(a.killEncryptor),
      };
      // SP-C restore-autonomy fields. PSR's eligibility gate (agent/autoir/trigger.py)
      // reads these from the forwarded alert payload; dropping them here makes the
      // autonomous-restore path un-triggerable end-to-end. Preserve when provided.
      //
      // These four are STICKY: when the body omits one, it is inherited from the
      // client's stored profile rather than dropped. `enabled`/`killEncryptor`
      // above are deliberately NOT sticky — they are explicit-per-request toggles
      // with established defaults. The asymmetry is the point: silently losing
      // autoRestore disables autonomous restore with no error and no symptom
      // until a real incident fails to recover, so a partial PATCH such as
      // {autoIRProfile:{enabled:true}} must not be able to re-create that state.
      const prev = (existingAutoIRProfile && typeof existingAutoIRProfile === 'object'
        && !Array.isArray(existingAutoIRProfile)) ? existingAutoIRProfile : {};
      if (a.autoRestore !== undefined) allowed.autoIRProfile.autoRestore = Boolean(a.autoRestore);
      else if (prev.autoRestore !== undefined) allowed.autoIRProfile.autoRestore = Boolean(prev.autoRestore);

      if (a.restoreAutonomy !== undefined) allowed.autoIRProfile.restoreAutonomy = a.restoreAutonomy === 'auto' ? 'auto' : 'gated';
      else if (prev.restoreAutonomy !== undefined) allowed.autoIRProfile.restoreAutonomy = prev.restoreAutonomy === 'auto' ? 'auto' : 'gated';

      if (a.holdIsolationForHuman !== undefined) allowed.autoIRProfile.holdIsolationForHuman = Boolean(a.holdIsolationForHuman);
      else if (prev.holdIsolationForHuman !== undefined) allowed.autoIRProfile.holdIsolationForHuman = Boolean(prev.holdIsolationForHuman);

      const margin = a.snapshotOnsetMarginMinutes !== undefined
        ? a.snapshotOnsetMarginMinutes
        : prev.snapshotOnsetMarginMinutes;
      if (margin !== undefined) {
        const m = Number(margin);
        allowed.autoIRProfile.snapshotOnsetMarginMinutes = (Number.isFinite(m) && m >= 0 && m <= 1440) ? Math.floor(m) : 10;
      }
    } else {
      return { error: 'autoIRProfile must be an object or null' };
    }
  }
  return allowed;
}

router.get('/', requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', list: true } }), (req, res) => {
  const clients = db.getAllClients();
  res.json(req.allowedClientIds === null ? clients : clients.filter(c => req.allowedClientIds.has(c.id)));
});

router.get('/:id', requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', param: 'id' } }), (req, res) => {
  const client = db.getClient(req.params.id);
  // Out-of-scope devices read as not-found so we don't leak their existence.
  if (!client) {
    return res.status(404).json({ error: 'Client not found' });
  }
  res.json(client);
});

// Non-admin company-scoped users may PATCH serverProfile on their own devices — intentional:
// serverProfile only enables read-only monitoring (no privileged actions).
router.patch('/:id', requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', param: 'id' } }), (req, res) => {
  // Read the client BEFORE validating so the sticky autoIRProfile fields can be
  // inherited from the stored profile. Validation still runs first against the
  // result, preserving the existing 400-before-404 ordering for a bad body on an
  // unknown client.
  const existing = db.getClient(req.params.id);
  const patchResult = validatePatch(req.body, existing?.autoIRProfile);
  if (patchResult.error) return res.status(400).json({ error: patchResult.error });
  const fields = patchResult;
  if (!existing) {
    return res.status(404).json({ error: 'Client not found' });
  }
  // A scoped operator may see/patch their own device, but must not reassign it
  // into a company outside their scope (that would move it out of their view
  // and into another tenant). Admins (allowedClientIds === null) are unrestricted.
  if (fields.companyId !== undefined && req.user?.role !== 'admin') {
    const ownCompanies = new Set(req.user?.companyIds ?? []);
    if (!ownCompanies.has(fields.companyId)) {
      return res.status(403).json({ error: 'forbidden: target company not in your scope' });
    }
  }
  // operatorEnforce is the fail-closed signed-action gate. Toggling it (esp.
  // DISABLING an admin's enforcement decision) is an admin-only control, matching
  // dispatch-halt and decommission — a company-scoped operator must not be able to
  // strip enforcement and then dispatch unsigned actions.
  if (fields.operatorEnforce !== undefined && req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'forbidden: operatorEnforce is admin-only' });
  }
  if (fields.backupProfile && !fields.backupProfile.repoId) fields.backupProfile.repoId = req.params.id;
  const updated = db.updateClient(req.params.id, fields);
  if (!updated) return res.status(404).json({ error: 'Client not found' });
  let auditDetail = `id=${req.params.id} fields=${Object.keys(fields).join(',')}`;
  if (fields.serverProfile !== undefined) {
    const sp = fields.serverProfile;
    const spSummary = sp === null ? 'cleared'
      : sp.isServer ? `on(${sp.watchedServices.length} services)`
      : 'off';
    auditDetail += ` serverProfile=${spSummary}`;
  }
  if (fields.backupProfile !== undefined) {
    const bp = fields.backupProfile;
    auditDetail += ` backupProfile=${bp === null ? 'cleared' : bp.enabled ? `on(${bp.paths.length} paths)` : 'off'}`;
  }
  if (fields.ransomwareProfile !== undefined) {
    const rp = fields.ransomwareProfile;
    auditDetail += ` ransomwareProfile=${rp === null ? 'default' : rp.enabled ? `on(${rp.paths.length} paths)` : 'off'}`;
  }
  audit.log(req, 'client.update', auditDetail);
  // Push the new profile to the live agent so server-health scanning
  // starts/stops without an agent restart.
  if (fields.serverProfile !== undefined) {
    req.io.to(`agent:${req.params.id}`).emit('config_update', { serverProfile: updated.serverProfile });
  }
  if (fields.backupProfile !== undefined) {
    const payload = { backupProfile: updated.backupProfile };
    if (updated.backupProfile?.enabled) {
      const creds = getBackupSecrets(req.params.id);
      if (creds) payload.backupCredentials = creds;
    }
    req.io.to(`agent:${req.params.id}`).emit('config_update', payload);
    // When the profile is disabled or cleared, zombie-resolve any open backup
    // alerts. These kinds are excluded from the 75-min staleness sweep, so
    // without this they would stay open forever.
    const bp = updated.backupProfile;
    if (!bp || bp.enabled === false) {
      const { fireServerSignalWebhook } = require('../psrWebhook.js');
      const client = db.getClient(req.params.id);
      for (const k of ['backup_failed', 'backup_integrity_failed', 'backup_stale']) {
        const resolved = db.resolveServerAlert(req.params.id, k, null);
        if (resolved) {
          socketEmit.emitForClient(req.io, 'alert_updated', resolved.client_id, resolved);
          fireServerSignalWebhook(
            { severity: resolved.severity, kind: k, service: null,
              detail: 'Auto-resolved: backup disabled.', status: 'resolved', timestamp: Date.now() },
            client,
          ).catch((e) => console.warn('[psr-webhook] backup-disabled:', e?.message));
        }
      }
    }
  }
  if (fields.ransomwareProfile !== undefined) {
    req.io.to(`agent:${req.params.id}`).emit('config_update', { ransomwareProfile: updated.ransomwareProfile });
  }
  // Push operatorEnforce so the agent's signature-required gate flips without a
  // reconnect. The heartbeat reconciler re-pushes on divergence too, but this
  // makes the change take effect immediately (matches the profile emits above).
  if (fields.operatorEnforce !== undefined) {
    req.io.to(`agent:${req.params.id}`).emit('config_update', { operatorEnforce: updated.operatorEnforce });
  }
  if (fields.autoIRProfile !== undefined) {
    req.io.to(`agent:${req.params.id}`).emit('config_update', { autoIRProfile: updated.autoIRProfile });
  }
  socketEmit.broadcastClientList(req.io);
  res.json(updated);
});

router.delete('/:id', requireScope({ access: 'session', role: 'any', mfa: 'required', scope: { resource: 'client', param: 'id' } }), (req, res) => {
  if (!db.getClient(req.params.id)) {
    return res.status(404).json({ error: 'Client not found' });
  }
  const deleted = db.deleteClient(req.params.id);
  if (!deleted) return res.status(404).json({ error: 'Client not found' });
  audit.log(req, 'client.delete', `id=${req.params.id}`);
  socketEmit.broadcastClientList(req.io);
  res.json({ success: true });
});

// Permanently offboard a device: stop the agent (best-effort), revoke its
// tokens, purge its data, and tombstone it so it can never reconnect or
// re-onboard. Admin-only + typed-name confirm. NOT the same as DELETE /:id
// (which removes a stale record but lets a live agent re-register).
router.post('/:id/decommission', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), async (req, res) => {
  const client = db.getClient(req.params.id);
  if (!client) {
    const tomb = db.getTombstoneForClient(req.params.id);
    if (tomb) return res.json({ ok: true, alreadyDecommissioned: true, tombstoneId: tomb.id, results: [], warnings: tomb.warnings });
    return res.status(404).json({ error: 'Client not found' });
  }
  const canonical = client.name || client.id;
  if (req.body?.confirmName !== canonical) {
    return res.status(400).json({ error: `confirmName must exactly match '${canonical}'` });
  }
  // Verify an offered stop signature against the SESSION user's own keys
  // (staleness + replay too). An invalid one is DROPPED (never relayed or
  // sealed into the audit chain) and degrades to a warning — verification
  // failure never blocks the ban.
  const v = decommission.verifyStopProvenance(req.user, req.params.id, req.body?.stopProvenance);
  const result = await decommission.decommissionClient(req.params.id, {
    io: req.io,
    actor: req.user?.email || req.user?.id || 'unknown',
    stopProvenance: v.ok ? v.stopProvenance : undefined,
    stopRejectedReason: v.ok ? undefined : (v.reason || undefined),
  });
  audit.log(req, 'client.decommission', `id=${req.params.id} stopped=${result.stopped} warnings=${result.warnings.length}`);
  res.json({ ok: true, results: [result], tombstoneId: result.tombstoneId, warnings: result.warnings });
});

module.exports = router;
module.exports.validatePatch = validatePatch;
