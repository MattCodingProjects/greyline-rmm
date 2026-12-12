import { useState, useCallback } from 'react'
import { apiFetch } from '../../api'
import { buildOperatorProvenance } from '../lib/operatorDispatch'
import type { ActionType } from '../actions/catalog'

export type DispatchArgs = {
  clientIds: string[]            // all within ONE companyId (caller guarantees). v1: length 1.
  type: ActionType
  payload: Record<string, unknown>
  wait: boolean
}

export type DispatchResult = {
  clientId: string
  ok: boolean
  result?: { status?: string; exitCode?: number; stdout?: string; stderr?: string }
  error?: string
}

async function dispatchOne(clientId: string, type: ActionType, payload: Record<string, unknown>, wait: boolean): Promise<DispatchResult> {
  const body: Record<string, unknown> = { clientId, type, payload }
  if (wait) body.wait = true
  // Wave C: sign the dispatch when this browser has an enrolled operator key.
  // Devices with operatorEnforce reject unsigned actions; signing is a no-op
  // (null) otherwise so non-enforced devices keep working unchanged.
  const signed = await buildOperatorProvenance(clientId, type, payload)
  if (signed) {
    body.actionId = signed.actionId
    body.provenance = signed.provenance
  }
  try {
    const res = await apiFetch('/api/actions/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.status === 429) {
      const e = await res.json().catch(() => ({ error: 'rate limit reached' }))
      return { clientId, ok: false, error: e.error || 'rate limit reached' }
    }
    if (!res.ok) {
      const e = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
      return { clientId, ok: false, error: e.error || `HTTP ${res.status}` }
    }
    const data = await res.json()
    return { clientId, ok: true, result: data }
  } catch (e) {
    return { clientId, ok: false, error: (e as Error).message }
  }
}

export function useDispatchAction() {
  const [running, setRunning] = useState(false)
  const dispatch = useCallback(async (args: DispatchArgs): Promise<DispatchResult[]> => {
    setRunning(true)
    try {
      const out: DispatchResult[] = []
      for (const id of args.clientIds) {
        out.push(await dispatchOne(id, args.type, args.payload, args.wait))
      }
      return out
    } finally {
      setRunning(false)
    }
  }, [])
  return { dispatch, running }
}
