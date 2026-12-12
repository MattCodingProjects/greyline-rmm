import { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { setupMfa, enableMfa } from '../../auth.js'

type Props = { onEnrolled: () => void }
type Step = 'setup' | 'backup'

const FIELD =
  'w-full rounded-md bg-black/30 border border-white/10 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent/40'
const BTN =
  'rounded-md bg-gradient-to-b from-accent-light to-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_4px_14px_rgba(93,105,221,0.28)] hover:from-[#7d88f0] hover:to-[#6672e4] text-white text-xs font-bold tracking-wider uppercase py-2.5 px-4 transition-colors disabled:opacity-50 disabled:cursor-not-allowed'
const ALERT = 'text-xs text-severity-crit bg-severity-crit/10 border border-severity-crit/30 rounded-md px-3 py-2'

export function MfaEnrollment({ onEnrolled }: Props) {
  const [step, setStep] = useState<Step>('setup')
  const [secret, setSecret] = useState('')
  const [otpauthUrl, setOtpauthUrl] = useState('')
  const [code, setCode] = useState('')
  const [backupCodes, setBackupCodes] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    setupMfa()
      .then((r: { secret: string; otpauthUrl: string }) => {
        if (cancelled) return
        setSecret(r.secret)
        setOtpauthUrl(r.otpauthUrl)
      })
      .catch((e: Error) => !cancelled && setError(e.message || 'could not start setup'))
    return () => { cancelled = true }
  }, [])

  async function verify(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const r = await enableMfa(code.trim())
      setBackupCodes(r.backupCodes)
      setStep('backup')
    } catch (err) {
      setError((err as Error).message || 'verification failed')
    } finally {
      setBusy(false)
    }
  }

  async function copyCodes() {
    try {
      await navigator.clipboard.writeText(backupCodes.join('\n'))
      setCopied(true)
    } catch {
      setError('Could not copy — please use Download instead.')
    }
  }

  function downloadCodes() {
    const blob = new Blob([backupCodes.join('\n') + '\n'], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'greyline-backup-codes.txt'
    a.click()
    URL.revokeObjectURL(url)
  }

  if (step === 'backup') {
    return (
      <div className="space-y-4 max-w-sm">
        <h2 className="text-sm font-medium text-slate-200">Save your backup codes</h2>
        <p className="text-xs text-slate-500">
          Each code works once if you lose your authenticator. They are shown only now.
        </p>
        <ul className="grid grid-cols-2 gap-2 font-mono text-sm text-slate-200 bg-black/30 border border-white/10 rounded-md p-3">
          {backupCodes.map(c => <li key={c}>{c}</li>)}
        </ul>
        <div className="flex gap-2">
          <button type="button" onClick={downloadCodes}
            className="rounded-md border border-white/10 text-slate-300 text-xs px-3 py-2 hover:bg-white/5">
            Download
          </button>
          <button type="button" onClick={copyCodes}
            className="rounded-md border border-white/10 text-slate-300 text-xs px-3 py-2 hover:bg-white/5">
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        {error && <p role="alert" className={ALERT}>{error}</p>}
        <button type="button" onClick={onEnrolled} className={BTN}>I've saved these codes</button>
      </div>
    )
  }

  return (
    <div className="space-y-4 max-w-sm">
      <h2 className="text-sm font-medium text-slate-200">Set up two-factor authentication</h2>
      <p className="text-xs text-slate-500">
        Scan this QR code with an authenticator app (1Password, Authy, Google Authenticator),
        then enter the 6-digit code to confirm.
      </p>
      <div className="bg-white p-3 rounded-md w-fit">
        {otpauthUrl ? <QRCodeSVG value={otpauthUrl} size={160} /> : <div className="w-40 h-40" />}
      </div>
      <p className="text-xs text-slate-500">
        Can't scan? Enter this key manually:{' '}
        <span className="font-mono text-slate-300 break-all">{secret}</span>
      </p>
      <form onSubmit={verify} className="space-y-3">
        <label className="block">
          <span className="block text-[10px] uppercase tracking-[1.5px] text-slate-500 mb-1.5">Authentication code</span>
          <input type="text" value={code} onChange={e => setCode(e.target.value)}
            required autoComplete="one-time-code" className={FIELD} />
        </label>
        {error && <p role="alert" className={ALERT}>{error}</p>}
        <button type="submit" disabled={busy || !secret} className={BTN}>
          {busy ? 'Verifying…' : 'Verify & enable'}
        </button>
      </form>
    </div>
  )
}
