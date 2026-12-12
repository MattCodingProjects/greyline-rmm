import { useCallback } from 'react'
import { ShieldCheck } from 'lucide-react'
import { useFleet } from '../providers/FleetProvider'
import { selectAlerts, SECURITY_ALERT_TYPES } from '../hooks/selectors'
import { apiFetch } from '../../api'
import { toast } from 'sonner'
import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'
import { AlertRow } from './AlertRow'
import type { Alert } from '../providers/fleetReducer'

export function SecurityAlertsList() {
  const { state } = useFleet()
  const alerts = selectAlerts(state, {
    types: [...SECURITY_ALERT_TYPES],
    status: 'unresolved',
  })

  const onResolve = useCallback(async (id: Alert['id']) => {
    try {
      const r = await apiFetch(`/api/alerts/${id}/resolve`, { method: 'PATCH' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      toast.success('Alert resolved')
    } catch (e) {
      toast.error(`Resolve failed: ${(e as Error).message}`)
    }
  }, [])

  return (
    <DataPanel title={`Security alerts · ${alerts.length} open`}>
      {alerts.length === 0 ? (
        <EmptyState
          icon={<ShieldCheck size={28} strokeWidth={1.5} className="text-severity-ok" />}
          title="No open security alerts."
          hint="Authentication and agent events are clear."
        />
      ) : (
        <ul className="divide-y divide-white/5">
          {alerts.map(a => (
            <AlertRow
              key={a.id}
              alert={a}
              selected={false}
              onToggleSelect={() => {}}
              onResolve={onResolve}
            />
          ))}
        </ul>
      )}
    </DataPanel>
  )
}
