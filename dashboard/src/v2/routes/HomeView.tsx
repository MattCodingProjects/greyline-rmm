import { Link } from 'react-router-dom'
import { useFleet } from '../providers/FleetProvider'
import { selectUnassignedDevices } from '../hooks/selectors'
import { FleetStatusPanel } from '../panels/FleetStatusPanel'
import { LiveAlertFeed } from '../panels/LiveAlertFeed'
import { CustomerRoster } from '../panels/CustomerRoster'

export function HomeView() {
  const { state } = useFleet()
  const unassigned = selectUnassignedDevices(state).length

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {unassigned > 0 ? (
        <Link to="/customers/unassigned"
          className="block rounded-md border border-yellow-500/30 bg-yellow-500/5 px-4 py-2 text-sm text-yellow-200 hover:bg-yellow-500/10">
          {unassigned} device{unassigned === 1 ? '' : 's'} need assigning →
        </Link>
      ) : null}
      <FleetStatusPanel />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <LiveAlertFeed />
        <div>
          <h2 className="text-[10px] uppercase tracking-[1.5px] text-slate-500 mb-3">Customers</h2>
          <CustomerRoster />
        </div>
      </div>
    </div>
  )
}
