import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../providers/AuthProvider'
import { useFleet } from '../providers/FleetProvider'
import { StatusDot } from '../primitives/StatusDot'
import { CommandPalette } from './CommandPalette'

export function Header() {
  const { user, signOut } = useAuth()
  const { state } = useFleet()
  const online = state.clients.filter(c => c.status === 'online').length
  const total = state.clients.length
  const [paletteOpen, setPaletteOpen] = useState(false)
  const navigate = useNavigate()

  // Global Cmd/Ctrl+K opens the device/customer search palette.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <header className="flex items-center justify-between px-6 py-3 border-b border-white/5 bg-black/30 backdrop-blur-sm flex-shrink-0">
      <div className="flex items-center gap-3">
        <span className="text-sm font-semibold tracking-[2px] grad-text">GREYLINE</span>
        <span className="text-sm font-normal tracking-[2px] text-slate-600">MONITOR</span>
      </div>

      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          aria-label="Search devices and customers"
          className="flex items-center gap-2 text-[10px] text-slate-400 border border-white/10 rounded-md px-2 py-1 hover:bg-white/5 hover:text-slate-200 transition-colors"
          title="Search devices and customers (⌘K)"
        >
          <span>Search</span>
          <span className="text-slate-600">⌘K</span>
        </button>

        <div className="flex items-center gap-1.5">
          <StatusDot
            severity={state.connected ? 'ok' : 'crit'}
            pulse={!state.connected}
            label={state.connected ? 'Live: connected to server' : 'Disconnected from server'}
          />
          <span className="text-xs text-slate-500">{online} of {total} devices online</span>
        </div>

        {user && <span className="text-xs text-slate-500">{user.email || user.name || ''}</span>}

        <button
          type="button"
          onClick={() => navigate('/account/security')}
          className="text-[10px] font-bold tracking-wider text-slate-500 hover:text-white border border-white/10 rounded px-2 py-1 transition-colors"
        >
          ACCOUNT
        </button>

        <button
          onClick={signOut}
          className="text-[10px] font-bold tracking-wider text-slate-500 hover:text-white border border-white/10 rounded px-2 py-1 transition-colors"
        >
          SIGN OUT
        </button>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </header>
  )
}
