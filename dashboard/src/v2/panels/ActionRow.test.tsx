import { render } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'
import { describe, it, expect, vi } from 'vitest'
import { ActionRow } from './ActionRow'

const baseAction = {
  id: 'act-1',
  clientId: 'c-matt',
  type: 'kill_process',
  payload: { name: 'Music' },
  status: 'success' as const,
  dispatchedAt: Date.now() - 120_000,
  dispatchedBy: 'orchestrator',
  exitCode: 0,
  stdout: '',
  stderr: '',
}

function mount(propOverrides: Partial<Parameters<typeof ActionRow>[0]> = {}) {
  const onToggle = vi.fn()
  const utils = render(
    <ul>
      <ActionRow
        action={baseAction}
        deviceName="Matt MacBook"
        customerName="Acme Bank"
        selected={false}
        onToggle={onToggle}
        {...propOverrides}
      />
    </ul>,
  )
  return { onToggle, ...utils }
}

describe('ActionRow', () => {
  it('renders type, params, device, customer, dispatcher', () => {
    mount()
    expect(screen.getByText('kill_process')).toBeInTheDocument()
    expect(screen.getByText(/Music/)).toBeInTheDocument()
    expect(screen.getByText('Matt MacBook')).toBeInTheDocument()
    expect(screen.getByText('Acme Bank')).toBeInTheDocument()
    expect(screen.getByText(/orchestrator/)).toBeInTheDocument()
  })

  it('renders em-dash for empty payload', () => {
    mount({ action: { ...baseAction, type: 'reboot', payload: {} } })
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('checkbox calls onToggle with action id', () => {
    const { onToggle } = mount()
    fireEvent.click(screen.getByRole('checkbox'))
    expect(onToggle).toHaveBeenCalledWith('act-1')
  })

  it('reflects selected prop on checkbox', () => {
    mount({ selected: true })
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
  })

  it('left-border tone reflects status', () => {
    const { container, rerender } = render(
      <ul>
        <ActionRow action={baseAction} deviceName="m" customerName="c" selected={false} onToggle={() => {}} />
      </ul>,
    )
    const liOf = (root: typeof container) => root.querySelector('li') as HTMLElement
    expect(liOf(container).className).toContain('border-severity-ok')

    rerender(<ul><ActionRow action={{ ...baseAction, status: 'failed' }} deviceName="m" customerName="c" selected={false} onToggle={() => {}} /></ul>)
    expect(liOf(container).className).toContain('border-severity-crit')

    rerender(<ul><ActionRow action={{ ...baseAction, status: 'pending' }} deviceName="m" customerName="c" selected={false} onToggle={() => {}} /></ul>)
    expect(liOf(container).className).toContain('border-severity-idle')
  })

  it('expand toggle reveals stdout/stderr/exitCode', () => {
    mount({ action: { ...baseAction, status: 'failed', exitCode: -1, stderr: 'denied', stdout: '' } })
    expect(screen.queryByText(/denied/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /expand|details/i }))
    expect(screen.getByText(/denied/)).toBeInTheDocument()
    expect(screen.getByText(/exit:\s*-1/)).toBeInTheDocument()
  })

  it('smart-renders restart_service params', () => {
    mount({ action: { ...baseAction, type: 'restart_service', payload: { service: 'cupsd' } } })
    expect(screen.getByText(/cupsd/)).toBeInTheDocument()
  })

  it('smart-renders restart_app params', () => {
    mount({ action: { ...baseAction, type: 'restart_app', payload: { bundleId: 'com.spotify.client' } } })
    expect(screen.getByText(/com\.spotify\.client/)).toBeInTheDocument()
  })

  it('falls back gracefully on unknown status', () => {
    mount({ action: { ...baseAction, status: 'totally_made_up' as any } })
    const li = document.querySelector('li')!
    expect(li.className).toContain('border-severity-warn')
    expect(li.className).not.toContain('undefined')
  })
})
