// Resolves the effective dispatch halt for (client, actionType).
// Precedence: env backstop (total) > db fleet > db company > db client.
// DB-scoped halts exempt read-only diagnostics; the env backstop does not.
const db = require('./db');
const { isReadOnly } = require('./data/actionMeta.js');

function resolveHalt(client, type) {
  // Env backstop: break-glass total stop, even for read-only.
  const env = process.env.GREYLINE_DISPATCH_HALT;
  if (env && env !== '0' && env.toLowerCase() !== 'false') {
    return { halted: true, scope: 'env' };
  }
  // DB halts exempt read-only diagnostics so operators can still investigate.
  if (isReadOnly(type)) return { halted: false, scope: null };

  const state = db.getDispatchHalt();
  if (state.fleet?.halted) return { halted: true, scope: 'fleet' };
  if (client?.companyId && state.companies?.[client.companyId]?.halted) return { halted: true, scope: 'company' };
  if (client?.id && state.clients?.[client.id]?.halted) return { halted: true, scope: 'client' };
  return { halted: false, scope: null };
}

module.exports = { resolveHalt };
