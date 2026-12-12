import { Link, useParams } from 'react-router-dom'
import { useFleet } from '../providers/FleetProvider'
import { useDeviceMetricsHistory } from '../hooks/useDeviceMetricsHistory'
import { EmptyState } from '../primitives/EmptyState'
import { DeviceHeader } from '../panels/DeviceHeader'
import { DeviceServerControl } from '../panels/DeviceServerControl'
import { DeviceSecurityControl } from '../panels/DeviceSecurityControl'
import { DeviceBackupControl } from '../panels/DeviceBackupControl'
import { MetricCard } from '../panels/MetricCard'
import { DeviceProcesses } from '../panels/DeviceProcesses'
import { DeviceAlertsList } from '../panels/DeviceAlertsList'
import { DeviceActionsLog } from '../panels/DeviceActionsLog'
import { DeviceInstalledApps } from '../panels/DeviceInstalledApps'
import { DeviceDangerControl } from '../panels/DeviceDangerControl'
import { DeviceDecommissionControl } from '../panels/DeviceDecommissionControl'

export function DeviceDetailView() {
  const { id = '' } = useParams<{ id: string }>()
  const { state } = useFleet()
  const client = state.clients.find(c => c.id === id) ?? null
  const company = client ? state.companies.find(co => co.id === client.companyId) : undefined
  const { points, refetch, loading } = useDeviceMetricsHistory(id)

  if (!client) {
    return (
      <EmptyState
        title="Device not found."
        hint={<Link to="/" className="underline text-accent-light">Back to home</Link>}
      />
    )
  }

  const latest = points.length > 0 ? points[points.length - 1] : null

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <DeviceHeader
        client={client}
        company={company}
        companies={state.companies}
        onRefresh={refetch}
        refreshing={loading}
      />
      <DeviceServerControl client={client} />
      <DeviceSecurityControl client={client} />
      <DeviceBackupControl key={client.id} client={client} />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <MetricCard label="CPU"  value={latest?.cpu  ?? null} color="#707ceb" history={points.map(p => p.cpu)} />
        <MetricCard label="RAM"  value={latest?.ram  ?? null} color="#707ceb" history={points.map(p => p.ram)} />
        <MetricCard label="DISK" value={latest?.disk ?? null} color="#707ceb" history={points.map(p => p.disk)} />
      </div>
      <DeviceProcesses     clientId={id} client={client} />
      <DeviceInstalledApps clientId={id} />
      <DeviceAlertsList    clientId={id} />
      <DeviceActionsLog    clientId={id} />
      <DeviceDangerControl client={{ id: client.id, name: client.name as string | undefined, status: client.status }} />
      <DeviceDecommissionControl client={{ id: client.id, name: client.name as string | undefined, status: client.status }} />
    </div>
  )
}
