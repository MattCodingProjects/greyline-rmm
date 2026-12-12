import { useState } from 'react'
import { useAuth } from '../providers/AuthProvider'
import { MfaEnrollment } from './MfaEnrollment'
import { OperatorKeyEnrollment } from './OperatorKeyEnrollment'
import { disableMfa } from '../../auth.js'

const FIELD =
  'w-full rounded-md bg-black/30 border border-white/10 px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent/40'
const ALERT = 'text-xs text-severity-crit bg-severity-crit/10 border border-severity-crit/30 rounded-md px-3 py-2'

export function SecuritySettings() {
  const { user, refreshUser } = useAuth()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function disable(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await disableMfa(code.trim())
      await refreshUser()
    } catch (err) {
      setError((err as Error).message || 'could not disable MFA')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="p-6 max-w-lg">
      <h1 className="text-base font-semibold text-slate-200 mb-1">Account security</h1>
      <p className="text-xs text-slate-500 mb-6">Manage two-factor authentication for your account.</p>

      {user?.mfaEnabled ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-300">✓ Two-factor authentication is on.</p>
          <form onSubmit={disable} className="space-y-3">
            <label className="block">
              <span className="block text-[10px] uppercase tracking-[1.5px] text-slate-500 mb-1.5">Authentication code</span>
              <input type="text" value={code} onChange={e => setCode(e.target.value)}
                required autoComplete="one-time-code" disabled={busy} className={FIELD} />
            </label>
            {error && <p role="alert" className={ALERT}>{error}</p>}
            <button type="submit" disabled={busy}
              className="rounded-md border border-severity-crit/40 text-severity-crit text-xs font-bold tracking-wider uppercase py-2 px-4 hover:bg-severity-crit/10 disabled:opacity-50">
              {busy ? 'Disabling…' : 'Disable MFA'}
            </button>
          </form>
          <p className="text-[11px] text-slate-600">
            Note: admin and operator accounts must keep MFA on — disabling it will prompt re-enrollment on your next action.
          </p>
        </div>
      ) : (
        <MfaEnrollment onEnrolled={refreshUser} />
      )}

      <OperatorKeyEnrollment />
    </div>
  )
}
