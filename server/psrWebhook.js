'use strict';

let _missingConfigWarned = false;

function _sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Fire-and-forget POST of a server-class agent signal to PSR's ingest
 * endpoint (the SP2 signal bridge). Auth is X-API-Key — the same PSR key
 * the onboarding flow already uses via psrClient.js, so no new secrets.
 * Resolves on success OR after exhausting retries; never throws.
 *
 * No-op (silent + one warning) if PSR_BASE_URL or PSR_API_KEY is unset —
 * keeps the server working for operators who don't run PSR.
 */
async function fireServerSignalWebhook(signal, client) {
  const baseUrl = (process.env.PSR_BASE_URL || '').replace(/\/$/, '');
  const apiKey = process.env.PSR_API_KEY || '';
  if (!baseUrl || !apiKey) {
    if (!_missingConfigWarned) {
      console.warn('[psr-webhook] PSR_BASE_URL or PSR_API_KEY unset — server-signal webhooks disabled.');
      _missingConfigWarned = true;
    }
    return;
  }

  const baseMs = parseInt(process.env.PSR_WEBHOOK_RETRY_BASE_MS || '1000', 10);
  const timeoutMs = parseInt(process.env.PSR_WEBHOOK_TIMEOUT_MS || '8000', 10);
  const maxAttempts = 3;

  const body = JSON.stringify({
    clientId: client?.id ?? null,
    deviceName: client?.name || '',
    companyId: client?.companyId || '',
    severity: signal.severity,
    kind: signal.kind,
    service: signal.service ?? null,
    title: signal.title,
    description: signal.detail || '',
    status: signal.status || 'firing',
    ts: signal.timestamp ? new Date(signal.timestamp).toISOString() : new Date().toISOString(),
    contained: signal.contained ?? false,
    containment: signal.containment ?? null,
    autoIRProfile: client?.autoIRProfile ?? null,
  });
  const url = `${baseUrl}/alerts/ingest/greyline`;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
        body,
        signal: controller.signal,
      });
      if (r.ok) return;
      if (r.status >= 400 && r.status < 500) {
        console.warn(`[psr-webhook] PSR rejected signal "${signal.title}" with ${r.status} — not retrying.`);
        return;
      }
      console.warn(`[psr-webhook] PSR returned ${r.status} for "${signal.title}" (attempt ${attempt}/${maxAttempts})`);
    } catch (err) {
      console.warn(`[psr-webhook] network error sending "${signal.title}" (attempt ${attempt}/${maxAttempts}):`, err.message);
    } finally {
      clearTimeout(timer);
    }
    if (attempt < maxAttempts) {
      await _sleep(baseMs * Math.pow(2, attempt - 1));   // 1x, 2x, 4x
    }
  }
  console.error(`[psr-webhook] failed to deliver signal "${signal.title}" after ${maxAttempts} attempts`);
}

module.exports = { fireServerSignalWebhook };
