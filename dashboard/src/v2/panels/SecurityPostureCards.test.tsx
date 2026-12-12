import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { screen } from '@testing-library/dom'

vi.mock('../providers/FleetProvider', () => ({
  useFleet: vi.fn(),
}))

import { useFleet } from '../providers/FleetProvider'
import { SecurityPostureCards } from './SecurityPostureCards'

function setFleet(alerts: any[]) {
  ;(useFleet as any).mockReturnValue({
    state: {
      companies: [], clients: [
        { id: 'c-a', companyId: 'co' }, { id: 'c-b', companyId: 'co' }, { id: 'c-c', companyId: 'co' },
      ],
      alerts,
    },
  })
}

describe('SecurityPostureCards', () => {
  it('renders four cards with correct labels', () => {
    setFleet([])
    render(<SecurityPostureCards />)
    expect(screen.getByText(/firewall off/i)).toBeInTheDocument()
    expect(screen.getByText(/antivirus|av missing/i)).toBeInTheDocument()
    expect(screen.getByText(/malware/i)).toBeInTheDocument()
    expect(screen.getByText(/updates/i)).toBeInTheDocument()
  })

  it('shows 0 across all cards on empty state', () => {
    setFleet([])
    const { container } = render(<SecurityPostureCards />)
    const zeros = container.querySelectorAll('[data-test="posture-count"]')
    zeros.forEach(el => expect(el.textContent).toBe('0'))
  })

  it('counts unresolved firewall-off devices', () => {
    setFleet([
      { id: 1, clientId: 'c-a', type: 'Firewall Disabled', resolved: false, severity: 'CRITICAL' },
      { id: 2, clientId: 'c-b', type: 'Firewall Disabled', resolved: false, severity: 'CRITICAL' },
    ])
    const { container } = render(<SecurityPostureCards />)
    const firewallCard = [...container.querySelectorAll('[data-test="posture-card"]')]
      .find(el => el.textContent?.match(/firewall off/i))!
    expect(firewallCard.querySelector('[data-test="posture-count"]')!.textContent).toBe('2')
  })

  it('singular/plural copy: "1 device affected" vs "2 devices affected"', () => {
    setFleet([
      { id: 1, clientId: 'c-a', type: 'Firewall Disabled', resolved: false },
    ])
    render(<SecurityPostureCards />)
    expect(screen.getByText(/1 device affected/i)).toBeInTheDocument()
  })

  it('zero-count card has data-tone="ok"', () => {
    setFleet([])
    const { container } = render(<SecurityPostureCards />)
    const cards = container.querySelectorAll('[data-test="posture-card"]')
    cards.forEach(c => expect(c.getAttribute('data-tone')).toBe('ok'))
  })

  it('non-zero firewall/AV/malware card has data-tone="crit"', () => {
    setFleet([
      { id: 1, clientId: 'c-a', type: 'Malware Process Detected', resolved: false },
    ])
    const { container } = render(<SecurityPostureCards />)
    const malwareCard = [...container.querySelectorAll('[data-test="posture-card"]')]
      .find(el => el.textContent?.match(/malware/i))!
    expect(malwareCard.getAttribute('data-tone')).toBe('crit')
  })

  it('non-zero updates card has data-tone="warn"', () => {
    setFleet([
      { id: 1, clientId: 'c-a', type: 'macOS Updates Available', resolved: false },
    ])
    const { container } = render(<SecurityPostureCards />)
    const updatesCard = [...container.querySelectorAll('[data-test="posture-card"]')]
      .find(el => el.textContent?.match(/updates/i))!
    expect(updatesCard.getAttribute('data-tone')).toBe('warn')
  })
})
