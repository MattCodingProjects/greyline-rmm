import { useState } from 'react'
import { toast } from 'sonner'
import { apiFetch } from '../../api'
import { DataPanel } from '../primitives/DataPanel'
import { Button } from '../ui/button'

const PHONE_RE = /^\+[1-9]\d{6,14}$/

export function BotSendTestPanel() {
  const [to, setTo] = useState('')
  const [text, setText] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  const phoneValid = PHONE_RE.test(to)
  const textValid = text.length > 0 && text.length <= 1000
  const canSend = phoneValid && textValid

  const onSend = async () => {
    setBusy(true)
    try {
      const res = await apiFetch('/api/bot/send-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to, text }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      toast.success(`Sent to ${to}`)
      setTo('')
      setText('')
      setConfirming(false)
    } catch (e) {
      toast.error(`Send failed: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <DataPanel title="Send test message">
      <div className="px-4 py-3">
        {confirming ? (
          <div className="flex items-center gap-3 text-xs text-slate-300">
            <span>
              Send &ldquo;<span className="text-slate-100">{text}</span>&rdquo; to{' '}
              <span className="font-mono text-slate-100">{to}</span>?
              This is a real WhatsApp message.
            </span>
            <Button size="sm" variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" variant="default" onClick={onSend} disabled={busy}>
              {busy ? 'Sending…' : 'Confirm'}
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder="+27 82 123 4567"
              value={to}
              onChange={e => setTo(e.target.value.replace(/\s/g, ''))}
              className={`bg-white/5 border rounded-md px-3 py-1.5 text-sm w-44 font-mono ${
                to.length > 0 && !phoneValid ? 'border-red-500/60' : 'border-white/10'
              }`}
            />
            <input
              type="text"
              placeholder="Test message body…"
              value={text}
              onChange={e => setText(e.target.value)}
              className="flex-1 bg-white/5 border border-white/10 rounded-md px-3 py-1.5 text-sm"
            />
            <Button size="sm" variant="default" onClick={() => setConfirming(true)} disabled={!canSend}>
              Send
            </Button>
          </div>
        )}
      </div>
    </DataPanel>
  )
}
