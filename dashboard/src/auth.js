import { api } from './api.js';

const BASE = import.meta.env.VITE_SERVER_URL || 'http://localhost:3001';

// Auth-flow POST that does NOT fire the global `auth:unauthenticated` event.
// A 401 is surfaced as a typed error (err.status, err.code) for the caller to
// handle inline. What a 401 means depends on the call site: for login/loginMfa
// it means bad credentials or a bad code; for the session-authed enrollment
// functions (setupMfa/enableMfa/disableMfa) it means the session expired —
// those callers are responsible for handling err.status === 401 appropriately.
async function authPost(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'request failed');
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

// Returns either { user } or { mfaRequired: true, mfaToken }.
export async function login(email, password) {
  return authPost('/api/auth/login', { email, password });
}

// Completes a two-step login. `code` is a TOTP or a single-use backup code.
export async function loginMfa(mfaToken, code) {
  return authPost('/api/auth/login/mfa', { mfaToken, code });
}

// Enrollment / management (require an authed session cookie).
// Session-authed; a 401 here means the session expired — callers should handle err.status === 401.
export async function setupMfa() {
  return authPost('/api/auth/mfa/setup', {});
}
export async function enableMfa(code) {
  return authPost('/api/auth/mfa/enable', { code });
}
export async function disableMfa(code) {
  return authPost('/api/auth/mfa/disable', { code });
}

export async function logout() {
  await api.post('/api/auth/logout', {});
}

export async function me() {
  try {
    const { user } = await api.get('/api/auth/me');
    return user;
  } catch {
    return null;
  }
}
