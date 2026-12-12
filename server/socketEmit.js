// Scoped Socket.IO fan-out shared by index.js (socket handlers) and the REST
// routes (which emit via req.io). Live fleet events are operator-facing and MUST
// be scoped per recipient: a bare io.emit() reaches EVERY connected socket —
// including agent sockets that run as root on customer PCs — leaking the whole
// fleet's PII, metrics, and command output cross-tenant.
//
// Rules enforced here:
//   - agents (no socket.user) receive NONE of these events;
//   - operators receive only devices/companies they are scoped to (companyIds);
//   - admins / orchestrator (allowedClientIds === null) see the whole fleet.
// Targeted agent dispatch (remote_action / config_update via io.to('agent:id'))
// is a separate, intentionally-targeted channel and is unaffected.
const db = require('./db.js');
const { allowedClientIds, canSeeClient } = require('./middleware/scope.js');

// Connected dashboard (operator) sockets. Agent sockets never have socket.user
// set (the io.use handshake sets only socket.agentTokenId for agents), so this
// excludes them.
function dashboardSockets(io) {
  // Real Socket.IO server: the default namespace's `sockets` is a Map of live
  // sockets. Guard so a degenerate io (e.g. a test stub without .of) no-ops
  // instead of throwing — in production io is always the real Server.
  const nsp = typeof io?.of === 'function' ? io.of('/') : null;
  const sockets = nsp?.sockets;
  if (!sockets || typeof sockets.values !== 'function') return [];
  return [...sockets.values()].filter((s) => s.user);
}

// The client_list a given user is permitted to see (full fleet for admins).
function clientListFor(user) {
  const all = db.getAllClients();
  const allowed = allowedClientIds(user);
  return allowed === null ? all : all.filter((c) => allowed.has(c.id));
}

// Emit a per-device event only to dashboards permitted to see that device.
function emitForClient(io, event, clientId, payload) {
  for (const s of dashboardSockets(io)) {
    if (canSeeClient(s.user, clientId)) s.emit(event, payload);
  }
}

function canSeeCompany(user, companyId) {
  if (user?.role === 'admin' || user?.role === 'orchestrator') return true;
  return (user?.companyIds ?? []).includes(companyId);
}

// Emit a per-company event only to dashboards scoped to that company.
function emitForCompany(io, event, companyId, payload) {
  for (const s of dashboardSockets(io)) {
    if (canSeeCompany(s.user, companyId)) s.emit(event, payload);
  }
}

// Push each dashboard a client_list filtered to the devices it may see.
function broadcastClientList(io) {
  for (const s of dashboardSockets(io)) {
    s.emit('client_list', clientListFor(s.user));
  }
}

module.exports = {
  dashboardSockets,
  clientListFor,
  emitForClient,
  emitForCompany,
  broadcastClientList,
};
