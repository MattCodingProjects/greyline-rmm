const { getSession, hashAgentToken } = require('../auth.js');
const db = require('../db.js');

// Resolve a bearer token on /api/actions to a scoped orchestrator user, or null.
// Primary path: per-tenant hashed tokens (db.orchestratorTokens). The token
// carries the companyId, so the monitor — not the caller — decides scope.
function _resolveOrchestrator(req) {
  const authHeader = req.headers?.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const presented = authHeader.slice('Bearer '.length).trim();
  if (!presented) return null;

  // Scope: only valid on /api/actions/*
  const fullPath = req.originalUrl || ((req.baseUrl || '') + (req.path || ''));
  if (!fullPath.startsWith('/api/actions')) return null;

  // Per-tenant hashed token — the only accepted service auth. The shared
  // god-token was retired in action-authz Phase 2.
  const rec = db.getOrchestratorTokenByHash(hashAgentToken(presented));
  if (rec) {
    db.touchOrchestratorToken(rec.id);
    return {
      id: `orchestrator:${rec.companyId}`,
      role: 'orchestrator',
      type: 'orchestrator',
      companyId: rec.companyId,
      tokenId: rec.id,
    };
  }
  return null;
}

module.exports = function requireAuth(req, res, next) {
  // 1. Cookie session takes precedence (real human user)
  const sid = req.cookies?.sid;
  if (sid) {
    const session = getSession(sid);
    if (session) {
      const user = db.getUserById(session.userId);
      if (user) {
        req.user = user;
        req.sessionId = sid;
        return next();
      }
    }
  }

  // 2. Bearer token (per-tenant orchestrator service auth, scoped to /api/actions)
  const orch = _resolveOrchestrator(req);
  if (orch) {
    req.user = orch;
    req.sessionId = null;
    return next();
  }

  return res.status(401).json({ error: 'unauthenticated' });
};
