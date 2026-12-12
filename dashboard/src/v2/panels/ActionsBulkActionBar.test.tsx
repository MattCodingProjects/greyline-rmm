import { render } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'
import { describe, it, expect, vi } from 'vitest'
import { ActionsBulkActionBar } from './ActionsBulkActionBar'

describe('ActionsBulkActionBar', () => {
  it('renders selected count and Delete/Clear buttons', () => {
    render(<ActionsBulkActionBar count={3} busy={false} onDelete={vi.fn()} onClear={vi.fn()} />)
    expect(screen.getByText(/3 selected/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /delete from log/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^clear$/i })).toBeInTheDocument()
  })

  it('clicking Delete reveals confirm step', () => {
    const onDelete = vi.fn()
    render(<ActionsBulkActionBar count={2} busy={false} onDelete={onDelete} onClear={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /delete from log/i }))
    expect(screen.getByText(/can't be undone/i)).toBeInTheDocument()
    expect(onDelete).not.toHaveBeenCalled()
  })

  it('Confirm triggers onDelete', () => {
    const onDelete = vi.fn()
    render(<ActionsBulkActionBar count={2} busy={false} onDelete={onDelete} onClear={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /delete from log/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    expect(onDelete).toHaveBeenCalled()
  })

  it('Cancel returns to the default state without calling onDelete', () => {
    const onDelete = vi.fn()
    render(<ActionsBulkActionBar count={2} busy={false} onDelete={onDelete} onClear={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /delete from log/i }))
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }))
    expect(onDelete).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /delete from log/i })).toBeInTheDocument()
  })

  it('renders nothing when count is 0', () => {
    const { container } = render(<ActionsBulkActionBar count={0} busy={false} onDelete={vi.fn()} onClear={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('busy state disables both delete and clear', () => {
    render(<ActionsBulkActionBar count={2} busy={true} onDelete={vi.fn()} onClear={vi.fn()} />)
    const deleteBtn = screen.getByRole('button', { name: /delete from log|deleting/i }) as HTMLButtonElement
    const clearBtn  = screen.getByRole('button', { name: /^clear$/i }) as HTMLButtonElement
    expect(deleteBtn.disabled).toBe(true)
    expect(clearBtn.disabled).toBe(true)
  })
})
