'use strict';

const crypto = require('node:crypto');

let _missingConfigWarned = false;

function _signBody(body, secret, timestamp, nonce) {
  return 'sha256=' + crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${nonce}.`)
    .update(body)
    .digest('hex');
}

function _sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Fire-and-forget HMAC-signed POST to greyline-fixit's /alert endpoint.
 * Resolves on success OR after exhausting retries; never throws.
 *
 * No-op (silent + one warning) if FIXIT_WEBHOOK_URL or FIXIT_WEBHOOK_SECRET
 * is missing — this keeps the server backward-compatible for operators
 * who haven't deployed greyline-fixit yet.
 */
async function fireAlertWebhook(alert, client) {
  const url = process.env.FIXIT_WEBHOOK_URL;
  const secret = process.env.FIXIT_WEBHOOK_SECRET;
  if (!url || !secret) {
    if (!_missingConfigWarned) {
      console.warn('[fixit-webhook] FIXIT_WEBHOOK_URL or FIXIT_WEBHOOK_SECRET unset — alert webhooks disabled.');
      _missingConfigWarned = true;
    }
    return;
  }

  const baseMs = parseInt(process.env.FIXIT_WEBHOOK_RETRY_BASE_MS || '1000', 10);
  const maxAttempts = 3;

  const title = alert.title || (alert.message ? String(alert.message).slice(0, 100) : '(no title)');
  const body = JSON.stringify({
    alertId: alert.id,
    clientId: client?.id,
    severity: alert.severity,
    kind: alert.type,
    title,
    description: alert.message || '',
    ts: alert.timestamp ? new Date(alert.timestamp).toISOString() : new Date().toISOString(),
  });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomUUID();
  const sig = _signBody(body, secret, timestamp, nonce);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-greyline-signature': sig,
          'x-greyline-timestamp': timestamp,
          'x-greyline-nonce': nonce,
        },
        body,
      });
      if (r.ok) return;
      if (r.status >= 400 && r.status < 500) {
        console.warn(`[fixit-webhook] sidecar rejected alert ${alert.id} with ${r.status} — not retrying.`);
        return;
      }
      console.warn(`[fixit-webhook] sidecar returned ${r.status} for alert ${alert.id} (attempt ${attempt}/${maxAttempts})`);
    } catch (err) {
      console.warn(`[fixit-webhook] network error sending alert ${alert.id} (attempt ${attempt}/${maxAttempts}):`, err.message);
    }
    if (attempt < maxAttempts) {
      await _sleep(baseMs * Math.pow(2, attempt - 1));   // 1x, 2x, 4x
    }
  }
  console.error(`[fixit-webhook] failed to deliver alert ${alert.id} after ${maxAttempts} attempts`);
}

module.exports = { fireAlertWebhook };
