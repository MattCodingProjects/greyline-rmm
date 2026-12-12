import { buildOperatorProvenance } from './v2/lib/operatorDispatch';

const BASE = import.meta.env.VITE_SERVER_URL || 'http://localhost:3001';

async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('auth:unauthenticated'));
    throw new Error('unauthenticated');
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || 'request failed');
  }
  return res.status === 204 ? null : res.json();
}

export const api = {
  get: (p) => req('GET', p),
  post: (p, b) => req('POST', p, b),
  put: (p, b) => req('PUT', p, b),
  patch: (p, b) => req('PATCH', p, b),
  del: (p, b) => req('DELETE', p, b),
};

export const getDispatchHalt = () => req('GET', '/api/dispatch-halt');
export const setDispatchHalt = (body) => req('PATCH', '/api/dispatch-halt', body);
export const verifyAudit = () => req('GET', '/api/audit/verify');
export const attestCheckpoint = () => req('POST', '/api/audit/attest-checkpoint');
export const getActionMeta = () => req('GET', '/api/actions/meta');
export const dispatchAction = async (clientId, type, payload) => {
  const body = { clientId, type, payload };
  const signed = await buildOperatorProvenance(clientId, type, payload || {});
  if (signed) {
    body.actionId = signed.actionId;
    body.provenance = signed.provenance;
  }
  return req('POST', '/api/actions', body);
};

// Back-compat wrapper used by existing components. Uses session cookies
// (credentials: 'include') and preserves the raw-fetch shape callers expect.
// Also dispatches auth:unauthenticated on 401 so App.jsx can redirect to login.
export function apiFetch(url, options = {}) {
  return fetch(url, {
    ...options,
    credentials: 'include',
    headers: { ...(options.headers || {}) },
  }).then((res) => {
    if (res.status === 401) {
      window.dispatchEvent(new CustomEvent('auth:unauthenticated'));
    }
    return res;
  });
}
