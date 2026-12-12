import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../lib/incidents', () => ({ listIncidents: vi.fn() }));
vi.mock('../../socket', () => ({ default: { on: vi.fn(), off: vi.fn() } }));
import { listIncidents } from '../lib/incidents';
import { SocQueueView } from './SocQueueView';

const inc = (over: any = {}) => ({
  id: 'i1', companyId: 'co-A', companyName: 'Acme', status: 'open', severity: 'CRITICAL',
  title: 'Ransomware canary tripped — LAPTOP-1',
  signalRefs: [], signalCounts: { endpoint_alert: 2, email_threat: 1, vuln_finding: 0, edr_alert: 0 },
  firstSignalAt: 1, lastSignalAt: 2, createdAt: 1, updatedAt: 2,
  acknowledgedBy: null, acknowledgedAt: null, resolvedBy: null, resolvedAt: null, resolutionNote: null,
  relatedIncidentId: null, notifiedAt: null, escalationNotifiedAt: null,
  assessmentState: 'done',
  assessment: { summary: 'Likely active compromise.', recommendedAction: 'Isolate.', confidence: 88, model: 'm', assessedAt: 3 },
  ...over,
});

describe('SocQueueView', () => {
  beforeEach(() => vi.clearAllMocks());
  it('renders the queue with severity counts, AI one-liner, and signal badges', async () => {
    (listIncidents as any).mockResolvedValue([inc(), inc({ id: 'i2', severity: 'WARNING', title: 'Delivered phish → jane@co', assessmentState: 'failed', assessment: null })]);
    render(<MemoryRouter><SocQueueView /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/Ransomware canary tripped/)).toBeTruthy());
    expect(screen.getByText(/1 CRITICAL/)).toBeTruthy();
    expect(screen.getByText(/1 WARNING/)).toBeTruthy();
    expect(screen.getByText(/Likely active compromise/)).toBeTruthy();
    expect(screen.getByText(/needs human review/i)).toBeTruthy(); // failed assessment
    expect(screen.getAllByText('Acme').length).toBeGreaterThan(0);
  });
  it('shows the empty state', async () => {
    (listIncidents as any).mockResolvedValue([]);
    render(<MemoryRouter><SocQueueView /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/No open incidents/i)).toBeTruthy());
  });
  it('refetches on incident socket events', async () => {
    (listIncidents as any).mockResolvedValue([]);
    const socket = (await import('../../socket')).default as any;
    render(<MemoryRouter><SocQueueView /></MemoryRouter>);
    await waitFor(() => expect(listIncidents).toHaveBeenCalledTimes(1));
    const handler = socket.on.mock.calls.find((c: any) => c[0] === 'incident_new')?.[1];
    expect(handler).toBeTruthy();
    handler({});
    await waitFor(() => expect(listIncidents).toHaveBeenCalledTimes(2));
  });
});
