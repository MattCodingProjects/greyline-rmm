import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../lib/incidents', () => ({ listIncidents: vi.fn() }));
import { listIncidents } from '../lib/incidents';
import { CustomerIncidentsPanel } from './CustomerIncidentsPanel';

describe('CustomerIncidentsPanel', () => {
  beforeEach(() => vi.clearAllMocks());
  it('lists open incidents scoped to the company with links', async () => {
    (listIncidents as any).mockResolvedValue([
      { id: 'i1', severity: 'CRITICAL', title: 'Ransomware activity', status: 'open', lastSignalAt: Date.now(), signalCounts: { endpoint_alert: 1, email_threat: 0, vuln_finding: 0, edr_alert: 0 }, assessmentState: 'pending', assessment: null },
    ]);
    render(<MemoryRouter><CustomerIncidentsPanel companyId="co-A" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Ransomware activity')).toBeTruthy());
    expect((listIncidents as any).mock.calls[0][0]).toEqual({ companyId: 'co-A', status: 'open,acknowledged', limit: 20 });
    expect(screen.getAllByRole('link').some((a) => a.getAttribute('href') === '/soc/i1')).toBe(true);
  });
  it('renders a quiet empty state', async () => {
    (listIncidents as any).mockResolvedValue([]);
    render(<MemoryRouter><CustomerIncidentsPanel companyId="co-A" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/No open incidents/i)).toBeTruthy());
  });
});
