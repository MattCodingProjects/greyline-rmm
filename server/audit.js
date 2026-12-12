/**
 * Append-only audit log.
 * Writes one JSON line per event to audit.log in the server directory.
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_LOG_FILE = path.join(__dirname, 'audit.log');

function logFile() {
  return process.env.AUDIT_LOG_FILE || DEFAULT_LOG_FILE;
}

function extractIp(req) {
  // Use Express's trust-proxy-aware req.ip — derived from the RIGHT-most trusted hop of
  // X-Forwarded-For per `app.set('trust proxy', N)` — NOT the raw LEFT-most XFF value,
  // which is client-forgeable (an attacker can prepend any address). With the current
  // single Caddy hop (trust proxy=1) req.ip is the real connecting client. socket
  // .remoteAddress is the last-resort fallback for non-HTTP/synthetic callers.
  // NOTE: when Cloudflare proxy (orange-cloud) is enabled, switch to CF-Connecting-IP
  // AND lock the origin to Cloudflare IPs — see the D#3 hardening runbook.
  if (typeof req?.ip === 'string' && req.ip.length > 0) return req.ip;
  return req?.socket?.remoteAddress || null;
}

function log(req, action, detail = '') {
  const user = req?.user || null;
  const entry = {
    ts: new Date().toISOString(),
    userId: user?.id || 'anonymous',
    userEmail: user?.email || null,
    ip: extractIp(req),
    method: req?.method || null,
    path: req?.path || null,
    action,
    detail,
  };
  fs.appendFile(logFile(), JSON.stringify(entry) + '\n', err => {
    if (err) console.error('[audit] write error:', err.message);
  });
  // Side effect: fire a security alert for relevant events. Guarded so a bug
  // in alerting can never break the audit write (the source of truth).
  try {
    require('./securityAlert').maybeAlert(action, entry);
  } catch (e) {
    console.error('[audit] security-alert hook error:', e.message);
  }
}

module.exports = { log };
