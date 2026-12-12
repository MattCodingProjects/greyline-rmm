import { useEffect, useState } from 'react';
import { enrollKey, getEnrolledKey, clearEnrolledKey, isSigningSupported } from '../lib/operatorSigning';
import { api } from '../../api';

interface EnrolledKey { keyId: string; label?: string; enrolledAt?: number; }

export function OperatorKeyEnrollment() {
  const [keys, setKeys] = useState<EnrolledKey[]>([]);
  const [thisKeyId, setThisKeyId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mfaCode, setMfaCode] = useState('');

  async function refresh() {
    try {
      setKeys(await api.get('/api/auth/signing-keys'));
      const local = await getEnrolledKey();
      setThisKeyId(local?.keyId ?? null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load signing keys');
    }
  }
  useEffect(() => { refresh(); }, []);

  async function enroll() {
    // Server requires an MFA step-up (a signing key can authorize remote actions),
    // so a valid current authenticator code is mandatory. Validate before doing any
    // work — don't generate a keypair or POST without it.
    const code = mfaCode.trim();
    if (!/^\d{6}$/.test(code)) {
      setError('Enter your current 6-digit authenticator code to enroll a signing key.');
      return;
    }
    setBusy(true); setError('');
    try {
      const label = `${navigator.userAgent.includes('Firefox') ? 'Firefox' : navigator.userAgent.includes('Safari') && !navigator.userAgent.includes('Chrome') ? 'Safari' : 'Chrome'} — ${new Date().toLocaleDateString()}`;
      const { keyId, pub } = await enrollKey();
      await api.post('/api/auth/signing-keys', { keyId, pub, label, mfaCode: code });
      setMfaCode('');
      await refresh();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Enrollment failed');
    } finally { setBusy(false); }
  }

  async function revoke(keyId: string) {
    // Revoking mutates the operator's signing posture, so the server requires the
    // same MFA step-up as enrollment. Validate before sending.
    const code = mfaCode.trim();
    if (!/^\d{6}$/.test(code)) {
      setError('Enter your current 6-digit authenticator code to revoke a signing key.');
      return;
    }
    setBusy(true); setError('');
    try {
      await api.del(`/api/auth/signing-keys/${keyId}`, { mfaCode: code });
      setMfaCode('');
      if (keyId === thisKeyId) await clearEnrolledKey();
      await refresh();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Revoke failed');
    } finally { setBusy(false); }
  }

  if (!isSigningSupported()) {
    return (
      <section className="mt-6">
        <h2 className="text-sm font-semibold text-slate-200 mb-1">Signed actions</h2>
        <p className="text-sm text-slate-400">This browser does not support action signing (requires HTTPS and a current browser).</p>
      </section>
    );
  }

  return (
    <section className="mt-6">
      <h2 className="text-sm font-semibold text-slate-200 mb-1">Signed actions</h2>
      <p className="text-sm text-slate-400 mb-3">
        Enroll this browser to cryptographically sign the remote actions you dispatch.
        The private key never leaves this browser.
      </p>
      {error && <p className="text-sm text-rose-400 mb-2">{error}</p>}
      <div className="flex items-center gap-2">
        <input
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-label="Authenticator code"
          placeholder="6-digit code"
          value={mfaCode}
          onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          disabled={busy}
          className="w-28 rounded border border-slate-600 bg-slate-800 px-2 py-1.5 text-sm text-slate-100 disabled:opacity-50"
        />
        <button
          onClick={enroll}
          disabled={busy}
          className="rounded bg-sky-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {thisKeyId ? 'Re-enroll this browser' : 'Enroll this browser'}
        </button>
      </div>
      <p className="mt-1 text-xs text-slate-500">Enrolling or revoking a signing key requires your current authenticator code.</p>
      <ul className="mt-3 space-y-1">
        {keys.map(k => (
          <li key={k.keyId} className="flex items-center justify-between text-sm text-slate-300">
            <span>
              {k.label || k.keyId}{k.keyId === thisKeyId ? ' (this browser)' : ''}
            </span>
            <button onClick={() => revoke(k.keyId)} disabled={busy} className="text-rose-400 hover:underline">Revoke</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
