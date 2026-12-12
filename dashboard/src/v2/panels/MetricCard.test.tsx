import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { screen } from '@testing-library/dom'
import { MetricCard } from './MetricCard'

describe('MetricCard', () => {
  it('renders label and rounded integer value', () => {
    render(<MetricCard label="CPU" value={23.7} color="#ef4444" history={[20, 22, 24]} />)
    expect(screen.getByText('CPU')).toBeInTheDocument()
    expect(screen.getByText('24%')).toBeInTheDocument()
  })

  it('shows em-dash when value is null', () => {
    render(<MetricCard label="RAM" value={null} color="#f59e0b" history={[]} />)
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('shows "No data yet" when history has fewer than 2 points', () => {
    render(<MetricCard label="DISK" value={87} color="#10b981" history={[87]} />)
    expect(screen.getByText(/no data yet/i)).toBeInTheDocument()
  })

  it('applies color to the value text', () => {
    const { container } = render(
      <MetricCard label="CPU" value={50} color="#ef4444" history={[]} />
    )
    const valueEl = container.querySelector('[data-test="metric-value"]') as HTMLElement
    expect(valueEl.style.color).toBe('rgb(239, 68, 68)')
  })
})
