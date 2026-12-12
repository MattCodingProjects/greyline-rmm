import { useEffect, useMemo, useRef, useState } from 'react'
import { apiFetch } from '../../api'
import type { Client, Company } from '../providers/fleetReducer'

type Props = {
  client: Pick<Client, 'id' | 'companyId'>
  companies: Company[]
}

async function patchCompany(clientId: string, companyId: string): Promise<void> {
  const res = await apiFetch(`/api/clients/${clientId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ companyId }),
  })
  if (!res.ok) {
    const msg = await res.json().then((b: any) => b.error).catch(() => '')
    throw new Error(msg || `Failed (HTTP ${res.status})`)
  }
}

export function DeviceCustomerControl({ client, companies }: Props) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const rootRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    function dismiss() {
      setOpen(false); setCreating(false); setError(''); setSearch(''); setNewName('')
    }
    function onDocMouseDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) dismiss()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') dismiss()
    }
    document.addEventListener('mousedown', onDocMouseDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const current = companies.find(c => c.id === client.companyId)
  const currentHasIdentity = Boolean(current?.['psrTenantId'])

  const sorted = useMemo(
    () => [...companies].sort((a, b) => String(a.name).localeCompare(String(b.name))),
    [companies],
  )
  const filtered = sorted.filter(c => String(c.name ?? '').toLowerCase().includes(search.toLowerCase()))

  async function assign(companyId: string) {
    setBusy(true); setError('')
    try {
      await patchCompany(client.id, companyId)
      setOpen(false); setCreating(false); setSearch(''); setNewName('')
    } catch (e: any) {
      setError(e.message || 'Failed')
    } finally {
      setBusy(false)
    }
  }

  async function createAndAssign() {
    if (!newName.trim()) return
    setBusy(true); setError('')
    try {
      const res = await apiFetch('/api/companies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName.trim() }),
      })
      if (!res.ok) throw new Error('Could not create customer')
      const co = await res.json()
      await patchCompany(client.id, co.id)
      setOpen(false); setCreating(false); setSearch(''); setNewName('')
    } catch (e: any) {
      setError(e.message || 'Failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <span ref={rootRef} className="relative inline-block">
      <button
        type="button"
        aria-label="Change customer"
        onClick={() => setOpen(o => !o)}
        className={`inline-flex items-center gap-1 ${current ? 'text-slate-300' : 'text-yellow-400'} hover:text-white`}
      >
        {current?.name ? String(current.name) : 'Unassigned'} <span aria-hidden>✎</span>
      </button>

      {open ? (
        <div className="absolute z-20 mt-1 w-64 rounded-md border border-white/10 bg-brand-panel p-2 shadow-xl">
          {currentHasIdentity ? (
            <div className="mb-2 text-[10px] text-yellow-300/90">
              This device's WhatsApp-bot identity won't move automatically.
            </div>
          ) : null}

          {creating ? (
            <div className="space-y-2">
              <input
                autoFocus
                placeholder="Customer name"
                value={newName}
                onChange={e => setNewName(e.target.value)}
                className="w-full rounded bg-black/30 px-2 py-1 text-sm outline-none border border-white/10"
              />
              <div className="flex gap-2">
                <button disabled={busy || !newName.trim()} onClick={createAndAssign}
                  className="rounded bg-gradient-to-b from-accent-light to-accent text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_4px_14px_rgba(93,105,221,0.28)] hover:from-[#7d88f0] hover:to-[#6672e4] px-2 py-1 text-xs disabled:opacity-50">
                  {busy ? 'Saving…' : 'Create'}
                </button>
                <button onClick={() => setCreating(false)} className="rounded bg-white/[0.04] border border-white/[0.09] text-[#c9cbd0] hover:bg-white/[0.07] px-2 py-1 text-xs">Cancel</button>
              </div>
            </div>
          ) : (
            <>
              <input
                placeholder="Search customers…"
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="mb-2 w-full rounded bg-black/30 px-2 py-1 text-sm outline-none border border-white/10"
              />
              <div className="max-h-48 overflow-auto">
                {filtered.map(c => (
                  <button
                    key={c.id}
                    disabled={busy}
                    onClick={() => assign(c.id)}
                    className="block w-full truncate rounded px-2 py-1 text-left text-sm hover:bg-white/5 disabled:opacity-50"
                  >
                    {String(c.name)}{c.id === client.companyId ? ' (current)' : ''}
                  </button>
                ))}
              </div>
              <button onClick={() => setCreating(true)}
                className="mt-2 block w-full rounded px-2 py-1 text-left text-sm text-accent-light hover:bg-white/5">
                + New customer…
              </button>
            </>
          )}

          {error ? <div className="mt-2 text-[11px] text-red-400">{error}</div> : null}
        </div>
      ) : null}
    </span>
  )
}
