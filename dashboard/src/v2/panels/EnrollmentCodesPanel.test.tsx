import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { EnrollmentCodesPanel } from './EnrollmentCodesPanel'
import type { EnrollmentCode } from '../lib/enrollmentCodes'

// ── Module mocks ───────────────────────────────────────────────────────────────

vi.mock('../lib/enrollmentCodes', () => ({
  listEnrollmentCodes: vi.fn(),
  createEnrollmentCode: vi.fn(),
  revokeEnrollmentCode: vi.fn(),
}))

vi.mock('../hooks/useCompanies', () => ({
  useCompanies: vi.fn(),
}))

// Clipboard not available in jsdom
Object.defineProperty(navigator, 'clipboard', {
  value: { writeText: vi.fn().mockResolvedValue(undefined) },
  configurable: true,
})

import * as ecApi from '../lib/enrollmentCodes'
import { useCompanies } from '../hooks/useCompanies'

const mockList = vi.mocked(ecApi.listEnrollmentCodes)
const mockCreate = vi.mocked(ecApi.createEnrollmentCode)
const mockRevoke = vi.mocked(ecApi.revokeEnrollmentCode)
const mockUseCompanies = vi.mocked(useCompanies as () => unknown[])

// ── Fixtures ───────────────────────────────────────────────────────────────────

const COMPANIES = [
  { id: 'co-1', name: 'Acme Corp' },
  { id: 'co-2', name: 'Beta Inc' },
]

function makeCode(overrides: Partial<EnrollmentCode> = {}): EnrollmentCode {
  return {
    id: 'ec-1',
    companyId: 'co-1',
    companyName: 'Acme Corp',
    label: 'Test label',
    maxUses: 5,
    usedCount: 2,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    createdBy: 'admin',
    createdAt: new Date().toISOString(),
    status: 'active',
    ...overrides,
  }
}

// ── Setup ──────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.restoreAllMocks()
  mockUseCompanies.mockReturnValue(COMPANIES)
  mockList.mockResolvedValue([])
  mockCreate.mockReset()
  mockRevoke.mockReset()
})

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('EnrollmentCodesPanel', () => {
  describe('list', () => {
    it('renders the panel without codes when the list is empty', async () => {
      render(<EnrollmentCodesPanel />)
      expect(await screen.findByText(/no enrollment codes yet/i)).toBeInTheDocument()
    })

    it('shows codes with status badge, usage, and expiry', async () => {
      mockList.mockResolvedValue([
        makeCode({ status: 'active', usedCount: 1, maxUses: 10 }),
      ])
      render(<EnrollmentCodesPanel />)
      expect(await screen.findByText('ACTIVE')).toBeInTheDocument()
      // Row-level company name (the <option> also contains "Acme Corp"; use getAllBy)
      expect(screen.getAllByText(/Acme Corp/).length).toBeGreaterThanOrEqual(1)
      expect(screen.getByText(/1\/10 uses/)).toBeInTheDocument()
    })

    it('renders all four status badges correctly', async () => {
      mockList.mockResolvedValue([
        makeCode({ id: 'ec-1', status: 'active' }),
        makeCode({ id: 'ec-2', status: 'expired' }),
        makeCode({ id: 'ec-3', status: 'exhausted' }),
        makeCode({ id: 'ec-4', status: 'revoked' }),
      ])
      render(<EnrollmentCodesPanel />)
      expect(await screen.findByText('ACTIVE')).toBeInTheDocument()
      expect(screen.getByText('EXPIRED')).toBeInTheDocument()
      expect(screen.getByText('EXHAUSTED')).toBeInTheDocument()
      expect(screen.getByText('REVOKED')).toBeInTheDocument()
    })

    it('only shows Revoke on active codes', async () => {
      mockList.mockResolvedValue([
        makeCode({ id: 'ec-1', status: 'active' }),
        makeCode({ id: 'ec-2', status: 'expired' }),
      ])
      render(<EnrollmentCodesPanel />)
      await screen.findByText('ACTIVE')
      const revokeButtons = screen.queryAllByRole('button', { name: /revoke code for/i })
      expect(revokeButtons).toHaveLength(1)
    })

    it('shows a load error when the fetch fails', async () => {
      mockList.mockRejectedValue(new Error('network error'))
      render(<EnrollmentCodesPanel />)
      expect(await screen.findByRole('alert')).toHaveTextContent(/could not load codes/i)
    })
  })

  describe('generate form', () => {
    it('renders company options from useCompanies', async () => {
      render(<EnrollmentCodesPanel />)
      await screen.findByText(/no enrollment codes yet/i)
      expect(screen.getByRole('option', { name: 'Acme Corp' })).toBeInTheDocument()
      expect(screen.getByRole('option', { name: 'Beta Inc' })).toBeInTheDocument()
    })

    it('calls createEnrollmentCode with the form values', async () => {
      const record = makeCode({ id: 'ec-new', companyName: 'Acme Corp' })
      mockCreate.mockResolvedValue({ code: 'GRY-ABCD-1234', record })

      render(<EnrollmentCodesPanel />)
      await screen.findByText(/no enrollment codes yet/i)

      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'co-1' } })
      fireEvent.change(screen.getByLabelText(/max uses/i), { target: { value: '3' } })
      fireEvent.change(screen.getByLabelText(/expires after/i), { target: { value: '48' } })
      fireEvent.change(screen.getByLabelText(/label/i), { target: { value: 'Site A' } })
      fireEvent.click(screen.getByRole('button', { name: /generate code/i }))

      await waitFor(() =>
        expect(mockCreate).toHaveBeenCalledWith({
          companyId: 'co-1',
          maxUses: 3,
          ttlHours: 48,
          label: 'Site A',
        }),
      )
    })

    it('reveals the raw code once with a copy button after creation', async () => {
      const record = makeCode({ id: 'ec-new' })
      mockCreate.mockResolvedValue({ code: 'GRY-ABCD-1234', record })

      render(<EnrollmentCodesPanel />)
      await screen.findByText(/no enrollment codes yet/i)

      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'co-1' } })
      fireEvent.click(screen.getByRole('button', { name: /generate code/i }))

      expect(await screen.findByText('GRY-ABCD-1234')).toBeInTheDocument()
      expect(screen.getByText(/won't be shown again|once/i, { exact: false })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /copy enrollment code/i })).toBeInTheDocument()
    })

    it('dismisses the code reveal when the dismiss button is clicked', async () => {
      const record = makeCode({ id: 'ec-new' })
      mockCreate.mockResolvedValue({ code: 'GRY-ABCD-1234', record })

      render(<EnrollmentCodesPanel />)
      await screen.findByText(/no enrollment codes yet/i)
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'co-1' } })
      fireEvent.click(screen.getByRole('button', { name: /generate code/i }))
      await screen.findByText('GRY-ABCD-1234')

      fireEvent.click(screen.getByRole('button', { name: /I have saved this code/i }))
      expect(screen.queryByText('GRY-ABCD-1234')).not.toBeInTheDocument()
    })

    it('shows a validation error when no company is selected', async () => {
      render(<EnrollmentCodesPanel />)
      await screen.findByText(/no enrollment codes yet/i)
      fireEvent.click(screen.getByRole('button', { name: /generate code/i }))
      expect(await screen.findByRole('alert')).toHaveTextContent(/select a company/i)
      expect(mockCreate).not.toHaveBeenCalled()
    })

    it('shows the server error when createEnrollmentCode rejects', async () => {
      mockCreate.mockRejectedValue(new Error('maxUses out of range'))
      render(<EnrollmentCodesPanel />)
      await screen.findByText(/no enrollment codes yet/i)

      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'co-1' } })
      fireEvent.click(screen.getByRole('button', { name: /generate code/i }))
      expect(await screen.findByRole('alert')).toHaveTextContent(/maxUses out of range/i)
    })
  })

  describe('revoke', () => {
    it('requires confirmation before calling revokeEnrollmentCode', async () => {
      mockList.mockResolvedValue([makeCode({ id: 'ec-1', status: 'active' })])
      render(<EnrollmentCodesPanel />)
      await screen.findByText('ACTIVE')

      // First click opens confirm
      fireEvent.click(screen.getByRole('button', { name: /revoke code for/i }))
      expect(mockRevoke).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: /confirm revoke/i })).toBeInTheDocument()
    })

    it('calls revokeEnrollmentCode on confirm and marks the row revoked', async () => {
      mockList.mockResolvedValue([makeCode({ id: 'ec-1', status: 'active' })])
      mockRevoke.mockResolvedValue({ ok: true, id: 'ec-1' })

      render(<EnrollmentCodesPanel />)
      await screen.findByText('ACTIVE')

      fireEvent.click(screen.getByRole('button', { name: /revoke code for/i }))
      fireEvent.click(screen.getByRole('button', { name: /confirm revoke/i }))

      await waitFor(() => expect(mockRevoke).toHaveBeenCalledWith('ec-1'))
      expect(await screen.findByText('REVOKED')).toBeInTheDocument()
    })

    it('cancelling confirm closes the confirm state without calling revoke', async () => {
      mockList.mockResolvedValue([makeCode({ id: 'ec-1', status: 'active' })])
      render(<EnrollmentCodesPanel />)
      await screen.findByText('ACTIVE')

      fireEvent.click(screen.getByRole('button', { name: /revoke code for/i }))
      fireEvent.click(screen.getByRole('button', { name: /cancel/i }))
      expect(mockRevoke).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: /revoke code for/i })).toBeInTheDocument()
    })

    it('shows a row-level error when revoke fails', async () => {
      mockList.mockResolvedValue([makeCode({ id: 'ec-1', status: 'active' })])
      mockRevoke.mockRejectedValue(new Error('Server error'))

      render(<EnrollmentCodesPanel />)
      await screen.findByText('ACTIVE')

      fireEvent.click(screen.getByRole('button', { name: /revoke code for/i }))
      fireEvent.click(screen.getByRole('button', { name: /confirm revoke/i }))

      expect(await screen.findByRole('alert')).toHaveTextContent(/server error/i)
    })
  })
})
