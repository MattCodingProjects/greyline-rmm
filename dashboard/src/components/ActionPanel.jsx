import { useState, useEffect, useRef } from 'react'
import socket from '../socket'
import { apiFetch, getActionMeta, dispatchAction } from '../api'

// Blast-radius badge colours
const BLAST_BADGE = {
  high:   'bg-red-900/50 text-red-300 border border-red-700/60',
  medium: 'bg-amber-900/40 text-amber-300 border border-amber-700/50',
  low:    'bg-emerald-900/30 text-emerald-400 border border-emerald-700/40',
}

// Required-payload fields for meta-driven actions. Without these, the generic
// buttons would dispatch an empty {} and the server's payload validator 400s.
// `optional: true` fields are omitted from the payload when left blank.
const PAYLOAD_SPEC = {
  restart_app:          [{ key: 'app',  label: 'App name',      placeholder: 'e.g. Google Chrome' }],
  clear_app_cache:      [{ key: 'app',  label: 'App key',       placeholder: 'e.g. chrome' }],
  update_app:           [{ key: 'app',  label: 'Package id',    placeholder: 'e.g. Google.Chrome' }],
  restart_service_tree: [{ key: 'name', label: 'Service name',  placeholder: 'e.g. W3SVC' }],
  recycle_app_pool:     [{ key: 'pool', label: 'App pool name', placeholder: 'e.g. DefaultAppPool' }],
  diagnose: [
    { key: 'focus', label: 'Focus', type: 'select', options: ['general', 'performance', 'app_crash', 'network'] },
    { key: 'app',   label: 'App (for app_crash)', placeholder: 'e.g. Google Chrome', optional: true },
  ],
}

function ActionModal({ title, children, onClose, onSubmit, submitting, submitLabel, submitDisabled }) {
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-brand-panel border border-brand-border rounded-xl p-5 w-96 max-w-[90vw]" onClick={e => e.stopPropagation()}>
        <h3 className="text-sm font-semibold text-white mb-4">{title}</h3>
        {children}
        <div className="flex justify-end gap-2 mt-4">
          <button onClick={onClose} className="text-xs text-slate-500 hover:text-white px-3 py-1.5">Cancel</button>
          <button onClick={onSubmit} disabled={submitting || submitDisabled} className="text-xs bg-amber-500 text-white rounded px-3 py-1.5 hover:opacity-80 disabled:opacity-40">
            {submitting ? 'Sending...' : (submitLabel || 'Execute')}
          </button>
        </div>
      </div>
    </div>
  )
}

function parseProcesses(csv) {
  const lines = csv.trim().split('\n')
  const seen = new Set()
  const result = []
  for (const line of lines) {
    // CSV format: "name","pid","session","session#","mem","status"
    const parts = line.match(/"([^"]*)"/g)
    if (!parts || parts.length < 2) continue
    const name = parts[0].replace(/"/g, '').trim()
    const pid = parseInt(parts[1].replace(/"/g, ''), 10)
    if (!name || isNaN(pid)) continue
    const key = `${name}:${pid}`
    if (!seen.has(key)) {
      seen.add(key)
      result.push({ name, pid })
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name))
}

export default function ActionPanel({ clientId }) {
  const [modal, setModal] = useState(null)
  const [input, setInput] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [results, setResults] = useState([])

  // Kill process dropdown state
  const [processes, setProcesses] = useState([])
  const [loadingProcesses, setLoadingProcesses] = useState(false)
  const [processSearch, setProcessSearch] = useState('')
  const [selectedProcess, setSelectedProcess] = useState(null)
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const searchRef = useRef(null)
  const pendingListRef = useRef(null)

  // Action metadata from /api/actions/meta
  const [actionMeta, setActionMeta] = useState({})
  // Pending high-blast action awaiting operator confirmation
  const [pendingBlast, setPendingBlast] = useState(null)
  // Meta-driven action awaiting payload input ({ type, spec })
  const [payloadModal, setPayloadModal] = useState(null)
  const [payloadValues, setPayloadValues] = useState({})

  useEffect(() => {
    getActionMeta().then(setActionMeta).catch(() => {})
  }, [])

  useEffect(() => {
    function handleResult(data) {
      if (data.clientId !== clientId) return

      if (data.type === 'list_processes') {
        pendingListRef.current = null
        setLoadingProcesses(false)
        if (data.status === 'success' && data.stdout) {
          setProcesses(parseProcesses(data.stdout))
        }
        return
      }

      setResults(prev => [data, ...prev].slice(0, 10))
      setSubmitting(false)
    }
    socket.on('action_result', handleResult)
    return () => socket.off('action_result', handleResult)
  }, [clientId])

  async function send(type, payload) {
    setSubmitting(true)
    setModal(null)
    setPendingBlast(null)
    await dispatchAction(clientId, type, payload || {})
  }

  // Intercept dispatch: show confirm modal for high-blast actions, dispatch immediately otherwise
  function requestAction(type, payload) {
    const meta = actionMeta[type]
    if (meta && meta.blastRadius === 'high') {
      setPendingBlast({ type, payload: payload || {}, meta })
    } else {
      send(type, payload || {})
    }
  }

  // Entry point for a meta-driven button: collect a payload first if the action
  // requires one, otherwise go straight to the dispatch (high-blast confirm) path.
  function openMetaAction(type) {
    const spec = PAYLOAD_SPEC[type]
    if (!spec) {
      requestAction(type)
      return
    }
    const seed = {}
    for (const f of spec) if (f.type === 'select') seed[f.key] = f.options[0]
    setPayloadValues(seed)
    setPayloadModal({ type, spec })
  }

  // All required fields filled? (selects always carry a default)
  const payloadComplete = payloadModal
    ? payloadModal.spec.every(f => f.optional || String(payloadValues[f.key] ?? '').trim())
    : false

  function submitPayload() {
    if (!payloadComplete) return
    const { type, spec } = payloadModal
    const payload = {}
    for (const f of spec) {
      const v = String(payloadValues[f.key] ?? '').trim()
      if (v) payload[f.key] = v
    }
    setPayloadModal(null)
    requestAction(type, payload)
  }

  async function openKillModal() {
    setSelectedProcess(null)
    setProcessSearch('')
    setProcesses([])
    setDropdownOpen(false)
    setModal('kill')
    setLoadingProcesses(true)
    const res = await apiFetch('/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, type: 'list_processes', payload: {} }),
    })
    const data = await res.json().catch(() => ({}))
    pendingListRef.current = data.actionId || null
    // result arrives via socket
  }

  const filtered = processSearch
    ? processes.filter(p => p.name.toLowerCase().includes(processSearch.toLowerCase()) || String(p.pid).includes(processSearch))
    : processes

  // Meta-driven action rows (exclude actions handled by existing bespoke buttons)
  const BESPOKE = new Set(['kill_process', 'restart_service', 'reboot', 'list_processes'])
  const metaEntries = Object.entries(actionMeta).filter(([type]) => !BESPOKE.has(type))

  return (
    <div className="bg-brand-panel border border-brand-border rounded-xl p-5">
      <h2 className="text-xs font-semibold text-slate-400 tracking-wider uppercase mb-4">Remote Actions</h2>

      {/* Existing bespoke action buttons */}
      <div className="flex flex-wrap gap-2 mb-3">
        <button onClick={openKillModal} className="text-xs border border-brand-border text-slate-400 hover:text-white hover:border-slate-500 rounded-lg px-3 py-1.5 transition-colors">
          Kill Process
        </button>
        <button onClick={() => { setInput(''); setModal('service') }} className="text-xs border border-brand-border text-slate-400 hover:text-white hover:border-slate-500 rounded-lg px-3 py-1.5 transition-colors">
          Restart Service
        </button>
        <button onClick={() => setModal('reboot')} className="text-xs border border-red-900/60 text-red-400 hover:bg-red-500/10 rounded-lg px-3 py-1.5 transition-colors">
          Reboot
        </button>
      </div>

      {/* Meta-driven action buttons with summary + blast-radius badge */}
      {metaEntries.length > 0 && (
        <div className="space-y-1.5 mb-3">
          {metaEntries.map(([type, meta]) => (
            <div key={type} className="flex items-center gap-2">
              <button
                onClick={() => openMetaAction(type)}
                className={`text-xs border rounded-lg px-3 py-1.5 transition-colors ${
                  meta.blastRadius === 'high'
                    ? 'border-red-900/60 text-red-400 hover:bg-red-500/10'
                    : 'border-brand-border text-slate-400 hover:text-white hover:border-slate-500'
                }`}
              >
                {type}
              </button>
              {meta.blastRadius && (
                <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold uppercase ${BLAST_BADGE[meta.blastRadius] || BLAST_BADGE.low}`}>
                  {meta.blastRadius}
                </span>
              )}
              {meta.summary && (
                <span className="text-[11px] text-slate-500 truncate">{meta.summary}</span>
              )}
            </div>
          ))}
        </div>
      )}

      {submitting && <p className="text-xs text-amber-400 mt-3 animate-pulse">Waiting for response...</p>}

      {results.length > 0 && (
        <div className="mt-4 space-y-2">
          {results.map((r, i) => (
            <div key={r.actionId || i} className={`border-l-2 ${r.status === 'success' ? 'border-l-emerald-500' : r.status === 'timeout' ? 'border-l-amber-500' : 'border-l-red-500'} bg-black/20 rounded-r p-3`}>
              <div className="flex items-center justify-between mb-1">
                <span className={`text-[10px] font-bold ${r.status === 'success' ? 'text-emerald-400' : r.status === 'timeout' ? 'text-amber-400' : 'text-red-400'}`}>
                  {r.status.toUpperCase()}
                </span>
                {r.exitCode !== undefined && <span className="text-[10px] text-slate-600">exit {r.exitCode}</span>}
              </div>
              {r.stdout && <pre className="text-[11px] text-slate-300 whitespace-pre-wrap break-all max-h-32 overflow-auto">{r.stdout}</pre>}
              {r.stderr && <pre className="text-[11px] text-red-400/80 whitespace-pre-wrap break-all mt-1">{r.stderr}</pre>}
            </div>
          ))}
        </div>
      )}

      {modal === 'kill' && (
        <ActionModal
          title="Kill Process"
          onClose={() => setModal(null)}
          onSubmit={() => {
            if (!selectedProcess) return
            send('kill_process', { pid: selectedProcess.pid })
          }}
          submitting={submitting}
        >
          {loadingProcesses ? (
            <p className="text-xs text-slate-400 animate-pulse py-2">Loading processes...</p>
          ) : (
            <div className="relative">
              <input
                ref={searchRef}
                autoFocus
                value={processSearch}
                onChange={e => { setProcessSearch(e.target.value); setDropdownOpen(true); setSelectedProcess(null) }}
                onFocus={() => setDropdownOpen(true)}
                placeholder={selectedProcess ? `${selectedProcess.name} (PID ${selectedProcess.pid})` : 'Search processes...'}
                className="w-full bg-brand-dark border border-brand-border rounded px-3 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
              {selectedProcess && !processSearch && (
                <div className="mt-1 text-xs text-amber-400 px-1">{selectedProcess.name} — PID {selectedProcess.pid}</div>
              )}
              {dropdownOpen && filtered.length > 0 && (
                <ul className="absolute z-10 mt-1 w-full bg-brand-dark border border-brand-border rounded-lg max-h-48 overflow-y-auto shadow-xl">
                  {filtered.slice(0, 100).map(p => (
                    <li
                      key={`${p.name}:${p.pid}`}
                      onMouseDown={() => { setSelectedProcess(p); setProcessSearch(''); setDropdownOpen(false) }}
                      className="flex items-center justify-between px-3 py-1.5 text-xs cursor-pointer hover:bg-white/5 text-slate-300"
                    >
                      <span>{p.name}</span>
                      <span className="text-slate-600 ml-2">{p.pid}</span>
                    </li>
                  ))}
                </ul>
              )}
              {dropdownOpen && processSearch && filtered.length === 0 && (
                <div className="absolute z-10 mt-1 w-full bg-brand-dark border border-brand-border rounded-lg px-3 py-2 text-xs text-slate-500">
                  No matching processes
                </div>
              )}
            </div>
          )}
        </ActionModal>
      )}

      {modal === 'service' && (
        <ActionModal title="Restart Service" onClose={() => setModal(null)} onSubmit={() => send('restart_service', { name: input.trim() })} submitting={submitting}>
          <input autoFocus value={input} onChange={e => setInput(e.target.value)} placeholder="Service name (e.g. Spooler, wuauserv)" className="w-full bg-brand-dark border border-brand-border rounded px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-amber-500" />
        </ActionModal>
      )}

      {modal === 'reboot' && (
        <ActionModal title="Reboot Device" onClose={() => setModal(null)} onSubmit={() => send('reboot', { delay: 5 })} submitting={submitting}>
          <p className="text-sm text-slate-300">This will restart the device in 5 seconds. Are you sure?</p>
        </ActionModal>
      )}

      {/* Payload input modal for meta-driven actions that require arguments */}
      {payloadModal && (
        <ActionModal
          title={payloadModal.type}
          onClose={() => setPayloadModal(null)}
          onSubmit={submitPayload}
          submitting={submitting}
          submitDisabled={!payloadComplete}
        >
          <div className="space-y-3">
            {payloadModal.spec.map(f => (
              <div key={f.key}>
                <label className="block text-xs text-slate-400 mb-1">{f.label}{f.optional ? '' : ' *'}</label>
                {f.type === 'select' ? (
                  <select
                    aria-label={f.label}
                    value={payloadValues[f.key] ?? f.options[0]}
                    onChange={e => setPayloadValues(v => ({ ...v, [f.key]: e.target.value }))}
                    className="w-full bg-brand-dark border border-brand-border rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-500"
                  >
                    {f.options.map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                ) : (
                  <input
                    aria-label={f.label}
                    autoFocus={payloadModal.spec[0].key === f.key}
                    value={payloadValues[f.key] ?? ''}
                    onChange={e => setPayloadValues(v => ({ ...v, [f.key]: e.target.value }))}
                    placeholder={f.placeholder}
                    className="w-full bg-brand-dark border border-brand-border rounded px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
                  />
                )}
              </div>
            ))}
          </div>
        </ActionModal>
      )}

      {/* High-blast-radius confirmation modal */}
      {pendingBlast && (
        <ActionModal
          title={`Confirm: ${pendingBlast.type}`}
          onClose={() => setPendingBlast(null)}
          onSubmit={() => send(pendingBlast.type, pendingBlast.payload)}
          submitting={submitting}
          submitLabel="Confirm"
        >
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold uppercase ${BLAST_BADGE.high}`}>high blast radius</span>
            </div>
            {pendingBlast.meta.summary && (
              <p className="text-sm text-slate-300">{pendingBlast.meta.summary}</p>
            )}
            {pendingBlast.meta.reversible === false && (
              <p className="text-xs text-red-400 font-medium">This action is irreversible.</p>
            )}
            <p className="text-xs text-slate-400">This action has a high impact. Are you sure you want to proceed?</p>
          </div>
        </ActionModal>
      )}
    </div>
  )
}
