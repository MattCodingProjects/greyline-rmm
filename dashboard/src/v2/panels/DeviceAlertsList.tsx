import { CheckCircle2 } from 'lucide-react'
import { useFleet } from '../providers/FleetProvider'
import { selectAlerts } from '../hooks/selectors'
import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'
import { AlertRow } from './AlertRow'

type Props = { clientId: string }

export function DeviceAlertsList({ clientId }: Props) {
  const { state } = useFleet()
  const alerts = selectAlerts(state, { clientId, status: 'unresolved' })

  return (
    <DataPanel title={`Device alerts · ${alerts.length} open`}>
      {alerts.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 size={28} strokeWidth={1.5} className="text-severity-ok" />}
          title="No open alerts on this device."
        />
      ) : (
        <ul className="divide-y divide-white/5">
          {alerts.map(a => (
            <AlertRow
              key={a.id}
              alert={a}
              selected={false}
              onToggleSelect={() => {}}
              onResolve={() => { /* read-only on device page in v1 */ }}
            />
          ))}
        </ul>
      )}
    </DataPanel>
  )
}
