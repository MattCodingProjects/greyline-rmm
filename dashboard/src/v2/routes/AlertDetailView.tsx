import { useParams, Link } from 'react-router-dom'
import { useFleet } from '../providers/FleetProvider'
import { AlertHeader } from '../panels/AlertHeader'
import { AlertContext } from '../panels/AlertContext'
import { AlertActions } from '../panels/AlertActions'
import { EmptyState } from '../primitives/EmptyState'

export function AlertDetailView() {
  const { id } = useParams<{ id: string }>()
  const { state } = useFleet()
  const alert = state.alerts.find(a => String(a.id) === String(id))

  if (!alert) {
    return (
      <EmptyState
        title="Alert not found."
        hint={<Link to="/" className="underline">Back to home</Link>}
      />
    )
  }

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <AlertHeader alert={alert} />
      <AlertContext alert={alert} />
      <AlertActions alert={alert} />
    </div>
  )
}
