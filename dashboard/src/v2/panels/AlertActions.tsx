import { useState } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { apiFetch } from '../../api'
import { DataPanel } from '../primitives/DataPanel'
import { Button } from '../ui/button'
import { toast } from 'sonner'
import type { Alert } from '../providers/fleetReducer'
import { useClient } from '../hooks/useClient'
import { ActionDrawer } from './ActionDrawer'
import { alertClientId } from '../utils/alertClientId'

export function AlertActions({ alert }: { alert: Alert }) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState<null | 'resolve' | 'delete'>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const clientId = alertClientId(alert)
  const client = useClient(clientId)

  async function resolve() {
    setBusy('resolve')
    try {
      const r = await apiFetch(`/api/alerts/${alert.id}/resolve`, { method: 'PATCH' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      toast.success('Alert resolved')
    } catch (e) {
      toast.error(`Resolve failed: ${(e as Error).message}`)
    } finally {
      setBusy(null)
    }
  }

  async function remove() {
    setBusy('delete')
    try {
      const r = await apiFetch(`/api/alerts/${alert.id}`, { method: 'DELETE' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      toast.success('Alert deleted')
      navigate('/')
    } catch (e) {
      toast.error(`Delete failed: ${(e as Error).message}`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <DataPanel title="Actions">
      <div className="p-4 flex flex-wrap gap-3">
        {clientId && (
          <Button asChild variant="outline">
            <Link to={`/devices/${clientId}`}>Open device →</Link>
          </Button>
        )}
        {client && (
          <Button variant="secondary" onClick={() => setDrawerOpen(true)} disabled={client.status !== 'online'}>
            Run action
          </Button>
        )}
        <Button variant="destructive" onClick={remove} disabled={busy !== null}>
          {busy === 'delete' ? 'Deleting…' : 'Delete'}
        </Button>
        <Button onClick={resolve} disabled={busy !== null || alert.resolved}>
          {busy === 'resolve' ? 'Resolving…' : alert.resolved ? 'Already resolved' : 'Mark resolved'}
        </Button>
      </div>
      {client && <ActionDrawer client={client} open={drawerOpen} onOpenChange={setDrawerOpen} />}
    </DataPanel>
  )
}
