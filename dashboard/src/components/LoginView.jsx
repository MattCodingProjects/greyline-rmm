import { useState } from 'react';
import { login, loginMfa } from '../auth.js';

const FIELD =
  'w-full rounded-md bg-black/30 border border-white/10 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent/40 transition-colors';
const LABEL = 'block text-[10px] uppercase tracking-[1.5px] text-slate-500 mb-1.5';
const SUBMIT =
  'w-full rounded-md bg-gradient-to-b from-accent-light to-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_4px_14px_rgba(93,105,221,0.28)] hover:from-[#7d88f0] hover:to-[#6672e4] text-white text-xs font-bold tracking-wider uppercase py-2.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50';

export default function LoginView({ onLoggedIn }) {
  const [step, setStep] = useState('password'); // 'password' | 'mfa'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submitPassword(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await login(email, password);
      if (res.mfaRequired) {
        setMfaToken(res.mfaToken);
        setStep('mfa');
        setCode('');
      } else {
        onLoggedIn(res.user);
      }
    } catch (err) {
      setError(err.message || 'login failed');
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await loginMfa(mfaToken, code.trim());
      onLoggedIn(res.user);
    } catch (err) {
      // An expired/invalid challenge means we must restart from the password step.
      if (/expired/i.test(err.message || '')) {
        setStep('password');
        setMfaToken('');
        setError('Your sign-in expired. Please enter your password again.');
      } else {
        setError(err.message || 'verification failed');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="glow-bg min-h-screen flex items-center justify-center px-4 text-slate-200">
      <div className="w-full max-w-sm">
        <div className="flex items-center justify-center gap-2 mb-6">
          <span className="text-base font-semibold tracking-[2px] grad-text">GREYLINE</span>
          <span className="text-base font-normal tracking-[2px] text-slate-600">MONITOR</span>
        </div>

        <div className="rounded-lg border border-white/10 bg-brand-panel/80 backdrop-blur-sm p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
          {step === 'password' ? (
            <>
              <h1 className="text-sm font-medium text-slate-300 mb-1">Operator sign-in</h1>
              <p className="text-xs text-slate-500 mb-5">Authorized operators only.</p>
              <form onSubmit={submitPassword} className="space-y-4">
                <label className="block">
                  <span className={LABEL}>Email</span>
                  <input type="email" value={email} onChange={e => setEmail(e.target.value)}
                    required autoFocus autoComplete="username" className={FIELD} />
                </label>
                <label className="block">
                  <span className={LABEL}>Password</span>
                  <input type="password" value={password} onChange={e => setPassword(e.target.value)}
                    required autoComplete="current-password" className={FIELD} />
                </label>
                {error && (
                  <p role="alert" className="text-xs text-severity-crit bg-severity-crit/10 border border-severity-crit/30 rounded-md px-3 py-2">{error}</p>
                )}
                <button type="submit" disabled={busy} className={SUBMIT}>
                  {busy ? 'Signing in…' : 'Sign in'}
                </button>
              </form>
            </>
          ) : (
            <>
              <h1 className="text-sm font-medium text-slate-300 mb-1">Two-factor verification</h1>
              <p className="text-xs text-slate-500 mb-5">Enter the 6-digit code from your authenticator app, or a backup code.</p>
              <form onSubmit={submitCode} className="space-y-4">
                <label className="block">
                  <span className={LABEL}>Authentication code</span>
                  <input type="text" value={code} onChange={e => setCode(e.target.value)}
                    required autoFocus autoComplete="one-time-code" className={FIELD} />
                </label>
                {error && (
                  <p role="alert" className="text-xs text-severity-crit bg-severity-crit/10 border border-severity-crit/30 rounded-md px-3 py-2">{error}</p>
                )}
                <button type="submit" disabled={busy} className={SUBMIT}>
                  {busy ? 'Verifying…' : 'Verify'}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
