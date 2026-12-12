import { render } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'
import { describe, it, expect, vi } from 'vitest'
import { ActionsList } from './ActionsList'

const baseAction = {
  id: 'a1', clientId: 'c', type: 'reboot', payload: {},
  status: 'success' as const, dispatchedAt: Date.now(), dispatchedBy: 'orchestrator',
}
const deviceNameById = { c: 'Matt MacBook' }
const customerNameByClientId = { c: 'Acme Bank' }

function mount(propOverrides: Partial<Parameters<typeof ActionsList>[0]> = {}) {
  return render(
    <ActionsList
      actions={[]}
      loading={false}
      selection={new Set()}
      deviceNameById={deviceNameById}
      customerNameByClientId={customerNameByClientId}
      onToggle={() => {}}
      onLoadMore={() => {}}
      onClearFilters={() => {}}
      emptyVariant="no-data"
      currentSearch=""
      atServerCap={false}
      canLoadMore={false}
      {...propOverrides}
    />,
  )
}

describe('ActionsList empty states', () => {
  it('renders "No actions yet" for the no-data variant', () => {
    mount({ actions: [], emptyVariant: 'no-data' })
    expect(screen.getByText(/no actions yet/i)).toBeInTheDocument()
  })

  it('renders "No matches for current filters" for the no-matches variant', () => {
    mount({ actions: [], emptyVariant: 'no-matches' })
    expect(screen.getByText(/no matches for current filters/i)).toBeInTheDocument()
  })

  it('renders "No matches for q" for the no-search-matches variant', () => {
    mount({ actions: [], emptyVariant: 'no-search-matches', currentSearch: 'disk' })
    expect(screen.getByText(/no matches for ['"]disk['"]/i)).toBeInTheDocument()
  })
})

describe('ActionsList pagination', () => {
  it('shows "Load more" when canLoadMore is true', () => {
    mount({ actions: [baseAction], canLoadMore: true })
    expect(screen.getByRole('button', { name: /load more/i })).toBeInTheDocument()
  })

  it('hides "Load more" when canLoadMore is false', () => {
    mount({ actions: [baseAction], canLoadMore: false })
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument()
  })

  it('shows "Showing latest 200" sentinel when atServerCap is true', () => {
    mount({ actions: [baseAction], atServerCap: true })
    expect(screen.getByText(/showing latest 200/i)).toBeInTheDocument()
  })

  it('Load more button invokes onLoadMore', () => {
    const onLoadMore = vi.fn()
    mount({ actions: [baseAction], canLoadMore: true, onLoadMore })
    fireEvent.click(screen.getByRole('button', { name: /load more/i }))
    expect(onLoadMore).toHaveBeenCalled()
  })

  it('disables Load more when loading=true', () => {
    mount({ actions: [baseAction], canLoadMore: true, loading: true })
    const btn = screen.getByRole('button', { name: /loading|load more/i })
    expect((btn as HTMLButtonElement).disabled).toBe(true)
  })

  it('prefers sentinel over Load more when both flags accidentally true', () => {
    mount({ actions: [baseAction], canLoadMore: true, atServerCap: true })
    expect(screen.getByText(/showing latest 200/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^load more$/i })).not.toBeInTheDocument()
  })
})

describe('ActionsList loading state', () => {
  it('shows Loading… when loading=true with no actions yet', () => {
    mount({ actions: [], loading: true })
    expect(screen.getByText(/loading/i)).toBeInTheDocument()
  })
})
