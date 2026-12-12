const express = require('express');
const router = express.Router();
const { requireScope } = require('../middleware/routePolicy.js');

const CHATBOT_URL = process.env.CHATBOT_INTERNAL_URL || 'http://localhost:3000';

// The bot admin proxy exposes every tenant's WhatsApp conversations (PII), so it
// is admin-only. requireScope's session access rejects orchestrator bearers
// (defense-in-depth: the bearer scope in requireAuth.js includes /api/actions/*,
// but bot endpoints are operator-only), then requires role:'admin'.

async function proxy(req, res, path) {
  const url = `${CHATBOT_URL}${path}`;
  try {
    const r = await fetch(url, {
      method: req.method,
      headers: {
        // The MONITOR presents a DEDICATED admin secret to the CHATBOT's admin API.
        // CHATBOT_ADMIN_TOKEN is the Wave-4 separation: it lets the chatbot admin
        // surface stop sharing a secret with the /api/actions orchestrator path.
        // We fall back to ORCHESTRATOR_TOKEN when it's unset, mirroring the chatbot's
        // own requireBearer fallback — so this stays fully transparent until
        // CHATBOT_ADMIN_TOKEN is set on BOTH sides (this monitor + the chatbot .env).
        // NOTE: neither of these is the retired per-tenant inbound god-token — that
        // one was replaced by the hashed `orchestratorTokens` DB collection used on
        // /api/actions. Do not "consolidate" these: removing this breaks the Bot tab.
        Authorization: `Bearer ${process.env.CHATBOT_ADMIN_TOKEN || process.env.ORCHESTRATOR_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: ['POST', 'PUT', 'PATCH'].includes(req.method) ? JSON.stringify(req.body) : undefined,
    });
    const text = await r.text();
    // A 401/403 here is the chatbot rejecting the MONITOR's admin bearer (the
    // CHATBOT_ADMIN_TOKEN/ORCHESTRATOR_TOKEN above — a gateway/config problem),
    // NOT the operator's dashboard session expiring. Forwarding it verbatim makes
    // the dashboard treat it as session loss and bounce the operator to login.
    // Remap to 502 so the Bot panel shows an error instead. Other statuses
    // (404, 5xx, ...) pass through unchanged.
    if (r.status === 401 || r.status === 403) {
      return res.status(502).json({
        error: 'bot backend auth failed',
        detail: `chatbot rejected the monitor's admin token (HTTP ${r.status})`,
      });
    }
    res.status(r.status).type('application/json').send(text);
  } catch (e) {
    res.status(502).json({ error: 'chatbot unreachable', detail: e.message });
  }
}

router.get('/health',        requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => proxy(req, res, '/admin/health'));
router.get('/volume',        requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => proxy(req, res, '/admin/volume'));
router.get('/conversations', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => proxy(req, res, '/admin/conversations'));
router.get('/conversations/:phone', requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => proxy(req, res, `/admin/conversations/${encodeURIComponent(req.params.phone)}`));
router.post('/send-test',    requireScope({ access: 'session', role: 'admin', mfa: 'required' }), (req, res) => proxy(req, res, '/admin/send-test'));

module.exports = router;
