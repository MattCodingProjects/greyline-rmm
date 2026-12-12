const { allowedClientIds, canSeeClient, allowedCompanyIds, canSeeCompany } = require('./scope.js');
const { mfaEnrollmentRequired } = require('./requireMfaEnrollment.js');

const ACCESS = new Set(['public', 'session', 'orchestrator', 'self']);
const ROLES = new Set(['any', 'admin']);
const RESOURCES = new Set(['client', 'company']);
const MFA = new Set(['required', 'exempt']);

// Validate a policy object at requireScope() call time (module load) so a
// malformed policy fails loudly at boot, never silently at request time.
function validatePolicy(p) {
  if (!p || typeof p !== 'object') throw new Error('requireScope: policy object required');
  if (!ACCESS.has(p.access)) throw new Error(`requireScope: invalid access '${p.access}'`);
  if (p.access === 'public' || p.access === 'self') {
    for (const k of ['role', 'scope', 'mfa']) {
      if (p[k] !== undefined) throw new Error(`requireScope: '${p.access}' policy must not set '${k}'`);
    }
    return;
  }
  // session | orchestrator
  if (!ROLES.has(p.role)) throw new Error(`requireScope: invalid role '${p.role}'`);
  if (!MFA.has(p.mfa)) throw new Error(`requireScope: invalid mfa '${p.mfa}'`);
  if (p.scope !== undefined) {
    const s = p.scope;
    if (!s || typeof s !== 'object' || !RESOURCES.has(s.resource)) {
      throw new Error('requireScope: scope.resource must be one of client|company');
    }
    const hasParam = typeof s.param === 'string';
    const hasList = s.list === true;
    if (hasParam === hasList) throw new Error('requireScope: scope needs exactly one of {param:<name>} or {list:true}');
  }
}

// Build a policy-enforcing middleware. The returned fn carries .__policy so the
// boot-time completeness check can see the route is covered.
function requireScope(policy) {
  validatePolicy(policy);
  const mw = function requireScopeMw(req, res, next) {
    if (policy.access === 'public' || policy.access === 'self') return next();
    if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
    if (policy.access === 'session' && req.user.role === 'orchestrator') {
      return res.status(401).json({ error: 'session required' });
    }
    if (policy.role === 'admin' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'admin required' });
    }
    if (policy.mfa === 'required' && mfaEnrollmentRequired(req.user)) {
      return res.status(403).json({ error: 'MFA enrollment required', code: 'mfa_enrollment_required' });
    }
    if (policy.scope) {
      const s = policy.scope;
      if (s.param) {
        const id = req.params ? req.params[s.param] : undefined;
        if (s.resource === 'client' && !canSeeClient(req.user, id)) return res.status(404).json({ error: 'Client not found' });
        if (s.resource === 'company' && !canSeeCompany(req.user, id)) return res.status(404).json({ error: 'Company not found' });
      } else {
        if (s.resource === 'client') req.allowedClientIds = allowedClientIds(req.user);
        if (s.resource === 'company') req.allowedCompanyIds = allowedCompanyIds(req.user);
      }
    }
    return next();
  };
  mw.__policy = policy;
  return mw;
}

// Reconstruct a router's mount prefix from its Express 4 layer.regexp.
// A router mounted at '/api/clients' has regexp source like
// '^\\/api\\/clients\\/?(?=\\/|$)'. Mounts at '/' set layer.regexp.fast_slash.
function _mountPath(layer) {
  if (layer.regexp && layer.regexp.fast_slash) return '';
  const src = (layer.regexp && layer.regexp.source) || '';
  const m = src.match(/^\^\\\/(.*)\\\/\?\(\?=\\\/\|\$\)\$?$/);
  if (!m) return null; // unknown shape — caller treats null defensively
  return '/' + m[1].replace(/\\\//g, '/');
}

// Walk an app/router stack collecting every leaf route with whether any of its
// handlers carries a requireScope tag.
function _collectRoutes(app) {
  const out = [];
  const walk = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) {
        const policied = layer.route.stack.some(l => l.handle && l.handle.__policy);
        const methods = Object.keys(layer.route.methods).filter(k => layer.route.methods[k]);
        for (const method of methods) {
          out.push({ method: method.toUpperCase(), path: prefix + layer.route.path, policied });
        }
      // LOAD-BEARING for the fail-closed completeness guarantee: this walker only
      // descends layers Express names 'router' (i.e. express.Router() instances).
      // A raw sub-express() app mounted with app.use('/path', subApp) gets a layer
      // named 'app', not 'router' — its routes would silently be invisible to this
      // walker and therefore invisible to the completeness check, defeating the
      // fail-closed guarantee for anything mounted under it. If anyone ever mounts
      // a sub-app (e.g. under /api), this walker MUST be extended to also descend
      // layer.name === 'app' layers, or the completeness check will pass while
      // real, unpoliced routes go unchecked.
      } else if (layer.name === 'router' && layer.handle && layer.handle.stack) {
        const mp = _mountPath(layer);
        walk(layer.handle.stack, prefix + (mp || ''));
      }
    }
  };
  const root = app._router ? app._router.stack : (app.stack || []);
  walk(root, '');
  return out;
}

// Throw if any collected route lacks a policy tag and isn't allowlisted.
function assertAllRoutesPolicied(app, { allowlist = new Set() } = {}) {
  const uncovered = _collectRoutes(app)
    .filter(r => !r.policied)
    .map(r => `${r.method} ${r.path}`)
    .filter(key => !allowlist.has(key));
  if (uncovered.length) {
    throw new Error('routePolicy: these routes have no requireScope policy:\n  ' + uncovered.join('\n  '));
  }
}

module.exports = { requireScope, assertAllRoutesPolicied, _collectRoutes };
