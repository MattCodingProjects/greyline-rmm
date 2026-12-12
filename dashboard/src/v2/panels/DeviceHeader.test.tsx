import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { DeviceHeader } from './DeviceHeader'
import type { Client } from '../providers/fleetReducer'

vi.mock('./ActionDrawer', () => ({
  ActionDrawer: ({ open }: { open: boolean }) => (open ? <div>DRAWER OPEN</div> : null),
}))

const client: Client = { id: 'c-1', name: 'MacBook', os: 'darwin', companyId: 'co-1', status: 'online' } as Client
const offlineClient: Client = { id: 'c-2', name: 'MacBook', os: 'darwin', companyId: 'co-1', status: 'offline' } as Client

describe('DeviceHeader', () => {
  it('opens the ActionDrawer from the Run action button', () => {
    render(<DeviceHeader client={client} company={undefined} onRefresh={() => {}} refreshing={false} />)
    expect(screen.queryByText('DRAWER OPEN')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /run action/i }))
    expect(screen.getByText('DRAWER OPEN')).toBeInTheDocument()
  })

  it('no longer renders a standalone Reboot button', () => {
    render(<DeviceHeader client={client} company={undefined} onRefresh={() => {}} refreshing={false} />)
    expect(screen.queryByRole('button', { name: /^reboot$/i })).not.toBeInTheDocument()
  })

  it('renders the device name and meta line', () => {
    render(<DeviceHeader client={client} company={undefined} onRefresh={() => {}} refreshing={false} />)
    expect(screen.getByRole('heading', { name: 'MacBook' })).toBeInTheDocument()
    expect(screen.getByText(/darwin/i)).toBeInTheDocument()
  })

  it('Refresh button calls onRefresh', () => {
    const onRefresh = vi.fn()
    render(<DeviceHeader client={client} company={undefined} onRefresh={onRefresh} refreshing={false} />)
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('Refresh button is disabled while refreshing', () => {
    render(<DeviceHeader client={client} company={undefined} onRefresh={() => {}} refreshing={true} />)
    expect(screen.getByRole('button', { name: /refreshing/i })).toBeDisabled()
  })

  it('Run action button is disabled when the device is offline', () => {
    render(<DeviceHeader client={offlineClient} company={undefined} onRefresh={() => {}} refreshing={false} />)
    expect(screen.getByRole('button', { name: /run action/i })).toBeDisabled()
  })

  it('renders the owner line when ownerName/ownerPhone are present', () => {
    const owned = { ...client, ownerName: 'Jane Smith', ownerPhone: '+27821234567' } as Client
    render(<DeviceHeader client={owned} company={undefined} onRefresh={() => {}} refreshing={false} />)
    expect(screen.getByText(/Jane Smith/)).toBeInTheDocument()
    expect(screen.getByText(/\+27821234567/)).toBeInTheDocument()
  })

  it('omits the owner line when no owner is set', () => {
    render(<DeviceHeader client={client} company={undefined} onRefresh={() => {}} refreshing={false} />)
    expect(screen.queryByTestId('device-owner')).not.toBeInTheDocument()
  })

  it('renders the customer control with the current company name', () => {
    const co = { id: 'co-1', name: 'Acme Bank' }
    render(<DeviceHeader client={client} company={co} companies={[co]} onRefresh={() => {}} refreshing={false} />)
    expect(screen.getByRole('button', { name: /change customer/i })).toBeInTheDocument()
  })
})
