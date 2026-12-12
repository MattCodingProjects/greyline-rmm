import { useState } from 'react'
import { Zap } from 'lucide-react'
import { Button } from '../ui/button'
import { StatusDot } from '../primitives/StatusDot'
import type { Client, Company } from '../providers/fleetReducer'
import { timeAgo } from '../utils/timeAgo'
import { ActionDrawer } from './ActionDrawer'
import { DeviceCustomerControl } from './DeviceCustomerControl'

type Props = {
  client: Client
  /** @deprecated The customer is now rendered via DeviceCustomerControl; kept so callers can keep passing it. */
  company?: Company | undefined
  companies?: Company[]
  onRefresh: () => void
  refreshing: boolean
}

export function DeviceHeader({ client, companies = [], onRefresh, refreshing }: Props) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const isOnline = client.status === 'online'
  const sev = isOnline ? 'ok' : 'crit'
  const name = String(client.name ?? client.id)
  const os = String(client.os ?? 'unknown')

  return (
    <div className="flex items-start gap-3">
      <StatusDot severity={sev} pulse={sev === 'crit'} className="mt-2" />
      <div className="min-w-0">
        <h1 className="text-xl font-semibold text-white truncate">{name}</h1>
        <div className="text-xs text-slate-500 mt-0.5">
          <DeviceCustomerControl client={client} companies={companies} /><span className="mx-1.5">·</span>
          {os}<span className="mx-1.5">·</span>
          last seen {timeAgo(client.lastSeen)}
        </div>
        {(client.ownerName || client.ownerPhone) ? (
          <div data-testid="device-owner" className="text-xs text-slate-500 mt-0.5">
            <span aria-hidden>👤 </span>
            {[client.ownerName, client.ownerPhone].filter(Boolean).join(' · ')}
          </div>
        ) : null}
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </Button>
        <Button size="sm" onClick={() => setDrawerOpen(true)} disabled={!isOnline}>
          <Zap className="size-4" /> Run action
        </Button>
      </div>
      <ActionDrawer client={client} open={drawerOpen} onOpenChange={setDrawerOpen} />
    </div>
  )
}
