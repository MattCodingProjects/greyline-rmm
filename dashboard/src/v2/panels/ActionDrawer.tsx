import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '../ui/sheet'
import { Button } from '../ui/button'
import type { Client } from '../providers/fleetReducer'
import { ACTION_CATALOG, CATEGORY_ORDER, type ActionDef, type ActionInput } from '../actions/catalog'
import { useDispatchAction, type DispatchResult } from '../hooks/useDispatchAction'
import { useRegisteredApps } from '../hooks/useRegisteredApps'

type Props = { client: Client; open: boolean; onOpenChange: (o: boolean) => void }

function isMac(os: unknown) { return String(os ?? '').toLowerCase().startsWith('darwin') || String(os ?? '').toLowerCase().startsWith('mac') }

function buildPayload(def: ActionDef, values: Record<string, string>): Record<string, unknown> {
  const p: Record<string, unknown> = {}
  for (const input of def.inputs) {
    const raw = (values[input.name] ?? '').trim()
    if (!raw) continue
    if (input.kind === 'int') { p[input.name] = parseInt(raw, 10); continue }
    if (input.kind === 'pid-or-name') { /^\d+$/.test(raw) ? (p.pid = parseInt(raw, 10)) : (p.name = raw); continue }
    p[input.name] = raw
  }
  return p
}

function inputValid(input: ActionInput, value: string): boolean {
  const v = (value ?? '').trim()
  if (!v) return !input.required
  if (input.kind === 'pid-or-name') return /^\d+$/.test(v) || (input.pattern?.test(v) ?? true)
  if (input.kind === 'int') return /^\d+$/.test(v)
  return input.pattern ? input.pattern.test(v) : true
}

export function ActionDrawer({ client, open, onOpenChange }: Props) {
  const { dispatch, running } = useDispatchAction()
  const { apps } = useRegisteredApps()
  const [selected, setSelected] = useState<ActionDef | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [confirming, setConfirming] = useState(false)
  const [results, setResults] = useState<DispatchResult[] | null>(null)

  const grouped = useMemo(() => CATEGORY_ORDER.map(cat => ({
    cat, items: ACTION_CATALOG.filter(a => a.category === cat),
  })).filter(g => g.items.length > 0), [])

  function pick(def: ActionDef) {
    setSelected(def)
    const init: Record<string, string> = {}
    def.inputs.forEach(i => { if (i.default) init[i.name] = i.default })
    setValues(init)
    setConfirming(false)
    setResults(null)
  }

  const visibleInputs = selected ? selected.inputs.filter(i => !(i.macOnly && !isMac(client.os))) : []
  const formValid = visibleInputs.every(i => inputValid(i, values[i.name] ?? ''))

  async function run() {
    if (!selected) return
    if (client.status !== 'online') {
      toast.error(`${String(client.name ?? client.id)} is offline — can't run actions`)
      return
    }
    if (selected.destructive && !confirming) { setConfirming(true); return }
    const res = await dispatch({
      clientIds: [client.id],
      type: selected.key,
      payload: buildPayload(selected, values),
      wait: selected.resultMode === 'wait',
    })
    setResults(res)
    setConfirming(false)
    const r0 = res[0]
    if (r0?.ok) toast.success(`${selected.label} dispatched`)
    else toast.error(`${selected.label} failed: ${r0?.error ?? 'unknown'}`)
  }

  const name = String(client.name ?? client.id)

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto bg-slate-950 border-slate-800">
        <SheetHeader>
          <SheetTitle className="text-white">Run action — {name}</SheetTitle>
        </SheetHeader>

        {!selected && (
          <div className="mt-4 space-y-4">
            {grouped.map(g => (
              <div key={g.cat}>
                <div className="text-[10px] uppercase tracking-[1.5px] text-slate-500 mb-1">{g.cat}</div>
                <div className="space-y-1">
                  {g.items.map(a => (
                    <button type="button" key={a.key} onClick={() => pick(a)}
                      className="w-full text-left rounded-md px-3 py-2 hover:bg-slate-800/60 transition-colors">
                      <div className="text-sm text-slate-100 flex items-center gap-2">
                        {a.label}
                        {a.destructive && <span title="Destructive" className="text-red-400 text-xs">⚠</span>}
                        {a.privileged && <span title="Needs admin" className="text-amber-400 text-xs">🔒</span>}
                      </div>
                      <div className="text-xs text-slate-500">{a.description}</div>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {selected && (
          <div className="mt-4 space-y-4">
            <button type="button" onClick={() => setSelected(null)} className="text-xs text-slate-400 hover:text-slate-200">← All actions</button>
            <div>
              <div className="text-sm text-slate-100 font-medium">{selected.label}</div>
              <div className="text-xs text-slate-500">{selected.description}</div>
              {selected.rateLimit && <div className="text-[10px] text-slate-500 mt-1">Limit: {selected.rateLimit}</div>}
              {selected.privileged && <div className="text-[10px] text-amber-400 mt-1">🔒 May fail if the agent lacks admin/root.</div>}
            </div>

            {visibleInputs.map(input => (
              <div key={input.name}>
                <label htmlFor={`act-${input.name}`} className="text-xs text-slate-400 block mb-1">{input.label}{input.required ? ' *' : ''}</label>
                {input.kind === 'app-key' ? (
                  <select id={`act-${input.name}`} value={values[input.name] ?? ''}
                    onChange={e => setValues(v => ({ ...v, [input.name]: e.target.value }))}
                    className="w-full bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-sm text-slate-100">
                    <option value="">Select an app…</option>
                    {apps.map(a => <option key={a.key} value={a.key}>{a.name}</option>)}
                  </select>
                ) : (
                  <input id={`act-${input.name}`} value={values[input.name] ?? ''} placeholder={input.placeholder}
                    onChange={e => setValues(v => ({ ...v, [input.name]: e.target.value }))}
                    className="w-full bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-sm text-slate-100" />
                )}
                {input.help && <div className="text-[10px] text-slate-500 mt-1">{input.help}</div>}
              </div>
            ))}

            {confirming && (
              <div className="text-xs text-amber-300 bg-amber-950/40 border border-amber-900/50 rounded-md p-2">
                {selected.label} on {name}? This can&apos;t be undone.
              </div>
            )}

            <div className="flex gap-2">
              {confirming && <Button size="sm" variant="secondary" onClick={() => setConfirming(false)} disabled={running}>Cancel</Button>}
              <Button size="sm" variant={selected.destructive ? (confirming ? 'destructive-solid' : 'destructive') : 'default'}
                onClick={run} disabled={!formValid || running}>
                {running ? 'Running…' : confirming ? 'Confirm' : 'Run'}
              </Button>
            </div>

            {results && results[0] && (
              <div className="mt-2">
                <div className={`text-xs ${results[0].ok ? 'text-emerald-400' : 'text-red-400'}`}>
                  {results[0].ok
                    ? (selected.resultMode === 'fire'
                        ? `Dispatched${selected.key === 'reboot' ? ' — the device will restart' : ''}`
                        : `Success (exit ${results[0].result?.exitCode ?? 0})`)
                    : `Failed: ${results[0].error}`}
                </div>
                {(results[0].result?.stdout || results[0].result?.stderr) && (
                  <pre className="mt-1 text-[11px] bg-slate-900 border border-slate-800 rounded-md p-2 overflow-x-auto whitespace-pre-wrap text-slate-300">
                    {results[0].result?.stdout}{results[0].result?.stderr ? `\n${results[0].result?.stderr}` : ''}
                  </pre>
                )}
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
