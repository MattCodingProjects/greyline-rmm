import { useParams, Link } from 'react-router-dom'
import { CustomerHeader } from '../panels/CustomerHeader'
import { DeviceGrid } from '../panels/DeviceGrid'
import { CustomerAlertsList } from '../panels/CustomerAlertsList'
import { CustomerActionsLog } from '../panels/CustomerActionsLog'
import { CustomerOffboardControl } from '../panels/CustomerOffboardControl'
import { CustomerIncidentsPanel } from '../panels/CustomerIncidentsPanel'
import { SecurityScansPanel } from '../panels/SecurityScansPanel'
import { ScanControlPanel } from '../panels/ScanControlPanel'
import { EmailSecurityPanel } from '../panels/EmailSecurityPanel'
import { EdrAlertsPanel } from '../panels/EdrAlertsPanel'
import { ComplianceAttestationPanel } from '../panels/ComplianceAttestationPanel'
import { CustomerTrainingPanel } from '../panels/CustomerTrainingPanel'
import { useCompany } from '../hooks/useClient'
import { useFleet } from '../providers/FleetProvider'
import { EmptyState } from '../primitives/EmptyState'

export function CustomerDetailView() {
  const { slug = '' } = useParams<{ slug: string }>()
  const company = useCompany(slug)
  const { state } = useFleet()

  if (!company) {
    return (
      <EmptyState
        title="Customer not found."
        hint={<Link to="/" className="underline">Back to home</Link>}
      />
    )
  }

  const devices = state.clients
    .filter(c => c.companyId === company.id)
    .map(c => ({ id: c.id, name: c.name as string | undefined, status: c.status }))

  return (
    // key={slug} remounts the whole subtree on customer navigation so no panel's
    // in-flight fetch for the previous customer can resolve and render its
    // confidential data under this customer (M10 stale-fetch race).
    <div key={slug} className="space-y-6 max-w-7xl mx-auto">
      <CustomerHeader slug={slug} />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <DeviceGrid companyId={slug} />
          <CustomerIncidentsPanel companyId={slug} />
          <SecurityScansPanel companyId={slug} />
          <ScanControlPanel companyId={slug} />
          <EmailSecurityPanel companyId={slug} />
          <EdrAlertsPanel companyId={slug} />
          <ComplianceAttestationPanel companyId={slug} />
          <CustomerTrainingPanel companyId={slug} />
          <CustomerActionsLog companyId={slug} />
        </div>
        <div>
          <CustomerAlertsList companyId={slug} />
        </div>
      </div>
      <CustomerOffboardControl company={{ id: company.id, name: company.name ?? company.id }} devices={devices} />
    </div>
  )
}
