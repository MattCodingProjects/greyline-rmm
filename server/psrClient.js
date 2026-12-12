// Server-to-server client for the PSR identity service.
// Authenticates via X-API-Key (env: PSR_BASE_URL).
//
// Onboarding (/identity/register, which creates/joins a tenant from a company
// name) uses a DEDICATED least-privilege key, PSR_ONBOARD_API_KEY, that only the
// monitor holds — so a general PSR API-key holder (chatbot, fixit) can't register
// arbitrary tenants. Falls back to PSR_API_KEY when PSR_ONBOARD_API_KEY is unset,
// so this is non-breaking until PSR's ONBOARD_API_KEYS gate is provisioned.

async function registerIdentity({ company, personName, phone, clientId, friendlyName }) {
  const baseUrl = (process.env.PSR_BASE_URL || '').replace(/\/$/, '');
  const apiKey = process.env.PSR_ONBOARD_API_KEY || process.env.PSR_API_KEY || '';
  if (!baseUrl || !apiKey) {
    throw new Error('PSR not configured (PSR_BASE_URL / PSR_ONBOARD_API_KEY / PSR_API_KEY unset)');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let res;
  try {
    res = await fetch(`${baseUrl}/identity/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
      body: JSON.stringify({ company, personName, phone, clientId, friendlyName }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).detail || ''; } catch { /* ignore */ }
    throw new Error(`PSR register failed: HTTP ${res.status} ${detail}`);
  }
  return res.json();
}

// Customer offboarding: remove a tenant's people/phones/devices from PSR so the
// WhatsApp bot stops recognizing them. Idempotent on the PSR side (unknown
// tenantId returns ok with zero counts), so decommission re-runs retry safely.
async function deregisterTenant(tenantId) {
  const baseUrl = (process.env.PSR_BASE_URL || '').replace(/\/$/, '');
  const apiKey = process.env.PSR_API_KEY || '';
  if (!baseUrl || !apiKey) {
    throw new Error('PSR not configured (PSR_BASE_URL / PSR_API_KEY unset)');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let res;
  try {
    res = await fetch(`${baseUrl}/identity/deregister`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
      body: JSON.stringify({ tenantId }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).detail || ''; } catch { /* ignore */ }
    throw new Error(`PSR deregister failed: HTTP ${res.status} ${detail}`);
  }
  return res.json();
}

function _auditBase() {
  const baseUrl = (process.env.PSR_BASE_URL || '').replace(/\/$/, '');
  const apiKey = process.env.PSR_AUDIT_API_KEY || process.env.PSR_API_KEY || '';
  if (!baseUrl || !apiKey) throw new Error('PSR audit anchoring not configured (PSR_BASE_URL / PSR_AUDIT_API_KEY unset)');
  const timeoutMs = parseInt(process.env.PSR_WEBHOOK_TIMEOUT_MS || '8000', 10);
  return { baseUrl, apiKey, timeoutMs };
}

async function anchorAuditHead({ seq, headHash, ts }) {
  const { baseUrl, apiKey, timeoutMs } = _auditBase();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/audit/anchor`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
      body: JSON.stringify({ seq, headHash, ts }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`PSR /audit/anchor HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

async function getAuditAnchors(sinceSeq = 0) {
  const { baseUrl, apiKey, timeoutMs } = _auditBase();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/audit/anchors?since=${encodeURIComponent(sinceSeq)}`, {
      method: 'GET',
      headers: { 'X-API-Key': apiKey },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`PSR /audit/anchors HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

async function attestCheckpoint({ droppedThrough, droppedHash, ts }) {
  const { baseUrl, apiKey, timeoutMs } = _auditBase();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/audit/checkpoint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
      body: JSON.stringify({ droppedThrough, droppedHash, ts }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`PSR /audit/checkpoint HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

async function getCheckpointAttestations() {
  const { baseUrl, apiKey, timeoutMs } = _auditBase();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/audit/checkpoints`, {
      method: 'GET',
      headers: { 'X-API-Key': apiKey },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`PSR /audit/checkpoints HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

module.exports = { registerIdentity, deregisterTenant, anchorAuditHead, getAuditAnchors, attestCheckpoint, getCheckpointAttestations };
