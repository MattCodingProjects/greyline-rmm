// Decommission orchestration — permanently offboard a device (or, via
// decommissionCompany in this module, a whole customer). Strict order:
// best-effort agent stop over the still-live socket -> revoke tokens ->
// kick sockets -> purge data -> tombstone + sealed audit. External-step
// failures (agent stop, PSR) degrade to warnings; the local block ALWAYS
// completes. Spec: docs/superpowers/specs/2026-07-17-client-decommission-design.md
const crypto = require('crypto');
const db = require('./db.js');
const socketEmit = require('./socketEmit.js');
const psrClient = require('./psrClient.js');
const { resolveHalt } = require('./dispatchHalt.js');
const { getImpact } = require('./data/actionMeta.js');
const provenance = require('./provenance.js');
const replayGuard = require('./replayGuard.js');
// routes/actions.js owns the _pending result-wait plumbing; no cycle (it never
// requires this module).
const actionsRoute = require('./routes/actions.js');

const STOP_WAIT_MS = Number(process.env.DECOMMISSION_STOP_WAIT_MS) || 5000;

// Verify an operator-signed decommission stop against the SESSION user's own
// enrolled keys + staleness window + replay guard, exactly like the operator
// branch of POST /api/actions. Called by the ROUTES (they have req.user);
// only a verified stop is relayed/adopted/sealed. Returns
// { ok:true, stopProvenance } to relay, or { ok:false, reason } to drop-and-warn
// — a bad/stale/replayed stop signature NEVER blocks the decommission.
function verifyStopProvenance(reqUser, clientId, stopProvenance) {
  if (!stopProvenance) return { ok: false, reason: null }; // no signature offered — not an error
  const prov = stopProvenance.provenance || {};
  const actionId = stopProvenance.actionId;
  if (prov.signer !== 'operator') return { ok: false, reason: 'unsupported stop signer' };
  const env = { actionId, clientId, type: 'agent_decommission', payload: {}, issuedAt: prov.issuedAt, keyId: prov.keyId };
  const sigOk = provenance.verifyWithKeys(env, prov.sig, prov.keyId, db.getOperatorKeysForUser(reqUser?.id));
  if (!actionId || !sigOk) return { ok: false, reason: 'stop signature invalid' };
  const issuedAt = Number(prov.issuedAt);
  const now = Date.now();
  const MAX_AGE = Number(process.env.PROVENANCE_MAX_AGE_MS) || 600000;
  const SKEW = Number(process.env.PROVENANCE_FUTURE_SKEW_MS) || 60000;
  if (!Number.isFinite(issuedAt) || now - issuedAt > MAX_AGE || issuedAt - now > SKEW) return { ok: false, reason: 'stop signature stale' };
  if (db.getActionById(actionId) || replayGuard.seenBefore(actionId)) return { ok: false, reason: 'stop signature replayed' };
  replayGuard.record(actionId, issuedAt);
  replayGuard.prune(now, MAX_AGE);
  return { ok: true, stopProvenance };
}

async function decommissionClient(clientId, { io, actor, stopProvenance, stopRejectedReason }) {
  const client = db.getClient(clientId);
  const warnings = [];
  let stopped = false;

  if (stopRejectedReason) {
    // The route dropped an offered stop signature (invalid/stale/replayed).
    // Record it and proceed with the unsigned stop path — a bad signature
    // never blocks the ban.
    warnings.push(`stop signature rejected (${stopRejectedReason}) — device blocked, not stopped`);
    stopProvenance = undefined;
  }

  // 1. Best-effort agent stop (only reachable while the socket is still live).
  if (client && client.status === 'online') {
    const halt = resolveHalt(client, 'agent_decommission');
    if (halt.halted) {
      warnings.push(`stop skipped: dispatch halted (scope=${halt.scope}) — device blocked, not stopped`);
    } else {
      let actionId = stopProvenance?.actionId || crypto.randomUUID();
      // Defense in depth: the route already replay-checks a verified stop's
      // actionId, but never insert a duplicate action row id regardless.
      if (db.getActionById(actionId)) actionId = crypto.randomUUID();
      db.insertAction({
        id: actionId, clientId, type: 'agent_decommission', payload: {},
        dispatchedAt: Date.now(), dispatchedBy: actor, status: 'pending',
        impact: getImpact('agent_decommission'),
      });
      // Seal signer/keyId/sig ONLY when a stop signature is present — the
      // routes verified it (verifyStopProvenance) before passing it in, so a
      // truthy stopProvenance here is trustworthy (non-repudiation).
      db.appendAuditEvent('action_dispatched', actor, {
        actionId, clientId, type: 'agent_decommission',
        ...(stopProvenance ? { signer: 'operator', keyId: stopProvenance.provenance?.keyId, sig: stopProvenance.provenance?.sig } : {}),
      });
      io.to(`agent:${clientId}`).emit('remote_action', {
        actionId, type: 'agent_decommission', payload: {},
        provenance: stopProvenance?.provenance || undefined,
      });
      const result = await actionsRoute.waitForResult(actionId, clientId, STOP_WAIT_MS);
      if (result && result.status === 'success') {
        stopped = true;
      } else if (result) {
        warnings.push(`stop not confirmed: agent replied ${result.status}${result.stderr ? ` (${result.stderr})` : ''} — device blocked`);
      } else {
        warnings.push(`stop not confirmed: no reply within ${STOP_WAIT_MS / 1000}s (agent may predate the decommission build) — device blocked`);
      }
    }
  } else {
    warnings.push('device offline — blocked, not stopped (the installed agent keeps running until manually removed; every reconnect is rejected)');
  }

  if (client?.backupProfile?.repoId) {
    warnings.push(`R2 backup repo '${client.backupProfile.repoId}' not deleted — manual cleanup`);
  }

  // 2. Revoke every active agent token.
  const tokens = db.getAgentTokensForClient(clientId);
  tokens.forEach(t => db.revokeAgentToken(t.id));

  // 3. Kick any live sockets (revoked token can't reconnect; tombstone backstops).
  io.in(`agent:${clientId}`).disconnectSockets(true);

  // 4. Purge (deleteClient clears metrics + alerts; purgeClientData the rest).
  db.deleteClient(clientId);
  db.purgeClientData(clientId);

  // 5. Tombstone + sealed audit.
  const tomb = db.addTombstone({
    kind: 'device', clientId,
    companyId: client?.companyId ?? null,
    displayName: client?.name || clientId,
    decommissionedBy: actor, warnings,
  });
  db.appendAuditEvent('client_decommissioned', actor, { clientId, tombstoneId: tomb.id, stopped, warnings });

  socketEmit.broadcastClientList(io);
  return { clientId, name: client?.name || clientId, stopped, tokensRevoked: tokens.length, purged: true, tombstoneId: tomb.id, warnings };
}

async function decommissionCompany(companyId, { io, actor, stopProvenances = {}, stopRejections = {} }) {
  const company = db.getCompany(companyId);
  const existingTomb = db.getTombstoneForCompanyId(companyId);
  const warnings = [];
  const results = [];
  const tenantId = company?.psrTenantId || existingTomb?.psrTenantId || null;

  // 1. Company tombstone FIRST — before any await — so a same-name legacy
  // onboard racing this flow trips the tombstone guard immediately (the
  // onboard path checks getTombstoneForCompanyName before getCompanyByName).
  // Warnings are refreshed with the final aggregate at the end of the flow.
  let tomb = existingTomb;
  if (!tomb) {
    tomb = db.addTombstone({
      kind: 'company', companyId,
      companyName: company?.name || '',
      psrTenantId: tenantId,
      displayName: company?.name || companyId,
      decommissionedBy: actor, warnings: [],
    });
  }

  // 2. Device flow for every device still assigned (empty on a re-run).
  const devices = db.getAllClients().filter(c => c.companyId === companyId);
  const swept = new Set();
  for (const d of devices) {
    // Sequential on purpose: each online device holds an up-to-STOP_WAIT_MS
    // wait, and company device counts are small.
    const r = await decommissionClient(d.id, { io, actor, stopProvenance: stopProvenances[d.id], stopRejectedReason: stopRejections?.[d.id] });
    swept.add(d.id);
    results.push(r);
    warnings.push(...r.warnings.map(w => `${r.name}: ${w}`));
  }

  // 3. Cut the chatbot's remote-action access + onboarding vouchers.
  const orch = db.getOrchestratorTokensForCompany(companyId);
  orch.forEach(t => db.revokeOrchestratorToken(t.id));
  const codes = db.listEnrollmentCodes().filter(c => c.companyId === companyId && !c.revoked);
  codes.forEach(c => db.revokeEnrollmentCode(c.id));

  // 4. PSR identity deregister — best-effort; a re-run retries from the tombstone.
  // null = never PSR-registered (nothing to remove) — distinct from false
  // (a registration existed and removal failed; re-run to retry).
  let psrDeregistered = tenantId ? false : null;
  if (tenantId) {
    try {
      await psrClient.deregisterTenant(tenantId);
      psrDeregistered = true;
    } catch (e) {
      warnings.push(`PSR deregister failed: ${e.message} — re-run this decommission to retry`);
    }
  }

  // 5. Re-sweep: a device that onboarded after the initial snapshot (during
  // the awaits above) would otherwise be orphaned by deleteCompany —
  // unblocked, undecommissioned, invisible to a re-run. The early tombstone
  // shrinks that window to near-zero; this catches anything that slipped in.
  const stragglers = db.getAllClients().filter(c => c.companyId === companyId && !swept.has(c.id));
  for (const d of stragglers) {
    const r = await decommissionClient(d.id, { io, actor });
    swept.add(d.id);
    results.push(r);
    warnings.push(...r.warnings.map(w => `${r.name}: ${w}`));
  }

  // 6. Delete the company (find-or-create by this name is already blocked by
  // the tombstone) and refresh the tombstone with the final warning aggregate.
  if (company) {
    db.deleteCompany(companyId);
    socketEmit.emitForCompany(io, 'company_deleted', companyId, { id: companyId });
  }
  db.updateTombstoneWarnings(tomb.id, warnings);
  db.appendAuditEvent('company_decommissioned', actor, {
    companyId, tombstoneId: tomb.id,
    devices: results.length, orchestratorTokensRevoked: orch.length,
    enrollmentCodesRevoked: codes.length, psrDeregistered, warnings,
  });

  socketEmit.broadcastClientList(io);
  return {
    ok: true, results,
    company: { orchestratorTokensRevoked: orch.length, enrollmentCodesRevoked: codes.length, psrDeregistered },
    tombstoneId: tomb.id, warnings,
  };
}

module.exports = { decommissionClient, decommissionCompany, verifyStopProvenance, STOP_WAIT_MS };
