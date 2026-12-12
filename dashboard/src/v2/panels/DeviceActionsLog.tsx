import { useFleet } from '../providers/FleetProvider'
import { useActions } from '../hooks/useActions'
import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'
import { ActionRow } from './ActionRow'

type Props = { clientId: string }

export function DeviceActionsLog({ clientId }: Props) {
  const { actions } = useActions({ clientId, limit: 20 })
  const { state } = useFleet()

  const client = state.clients.find(c => c.id === clientId)
  const deviceName = String(client?.name ?? clientId)
  const company = client ? state.companies.find(co => co.id === client.companyId) : undefined
  const customerName = String(company?.name ?? '—')

  return (
    <DataPanel title={`Recent actions · ${actions.length}`}>
      {actions.length === 0 ? (
        <EmptyState title="No actions dispatched on this device yet." />
      ) : (
        <ul className="divide-y divide-white/5">
          {actions.map(a => (
            <ActionRow
              key={a.id}
              action={a}
              deviceName={deviceName}
              customerName={customerName}
              selected={false}
              onToggle={() => {}}
            />
          ))}
        </ul>
      )}
    </DataPanel>
  )
}
