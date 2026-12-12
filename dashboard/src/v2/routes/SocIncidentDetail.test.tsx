import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
vi.mock('../lib/incidents', () => ({ getIncident: vi.fn(), updateIncidentStatus: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { getIncident, updateIncidentStatus } from '../lib/incidents';
import { SocIncidentDetail } from './SocIncidentDetail';

const detail = (over: any = {}) => ({
  id: 'i1', companyId: 'co-A', companyName: 'Acme', status: 'open', severity: 'CRITICAL',
  title: 'Ransomware activity on LAPTOP-1',
  signalRefs: [], signalCounts: { endpoint_alert: 1, email_threat: 1, vuln_finding: 0, edr_alert: 0 },
  firstSignalAt: 1, lastSignalAt: 2, createdAt: 1, updatedAt: 2,
  acknowledgedBy: null, acknowledgedAt: null, resolvedBy: null, resolvedAt: null, resolutionNote: null,
  relatedIncidentId: null, notifiedAt: null, escalationNotifiedAt: null,
  assessmentState: 'done',
  assessment: { summary: 'Phish then canary — likely compromise.', recommendedAction: 'Isolate the device now.', confidence: 88, model: 'm', assessedAt: 3 },
  signals: [
    { kind: 'email_threat', refId: 'e1', addedAt: 1, missing: false, severity: 'WARNING', title: 'phishing (delivered) → jane@co', detail: 'From evil@x: pay', occurredAt: 100, link: '/security/email/digest/co-A' },
    { kind: 'endpoint_alert', refId: 7, addedAt: 2, missing: false, severity: 'CRITICAL', title: 'ransomware_canary — LAPTOP-1', detail: 'canary hit', occurredAt: 200, link: '/alerts/7' },
  ],
  related: null,
  ...over,
});

function renderAt(id = 'i1') {
  return render(
    <MemoryRouter initialEntries={[`/soc/${id}`]}>
      <Routes><Route path="/soc/:id" element={<SocIncidentDetail />} /></Routes>
    </MemoryRouter>,
  );
}

describe('SocIncidentDetail', () => {
  beforeEach(() => vi.clearAllMocks());
  it('renders story, recommendation, and a linked signal timeline', async () => {
    (getIncident as any).mockResolvedValue(detail());
    renderAt();
    await waitFor(() => expect(screen.getByText(/Ransomware activity/)).toBeTruthy());
    expect(screen.getByText(/likely compromise/)).toBeTruthy();
    expect(screen.getByText(/Isolate the device now/)).toBeTruthy();
    const links = screen.getAllByRole('link');
    expect(links.some((a) => a.getAttribute('href') === '/alerts/7')).toBe(true);
    expect(links.some((a) => a.getAttribute('href') === '/security/email/digest/co-A')).toBe(true);
  });
  it('shows needs-human-review when assessment failed', async () => {
    (getIncident as any).mockResolvedValue(detail({ assessmentState: 'failed', assessment: null }));
    renderAt();
    await waitFor(() => expect(screen.getByText(/needs human review/i)).toBeTruthy());
  });
  it('acknowledge calls the API', async () => {
    (getIncident as any).mockResolvedValue(detail());
    (updateIncidentStatus as any).mockResolvedValue(detail({ status: 'acknowledged' }));
    renderAt();
    await waitFor(() => screen.getByRole('button', { name: /acknowledge/i }));
    fireEvent.click(screen.getByRole('button', { name: /acknowledge/i }));
    await waitFor(() => expect(updateIncidentStatus).toHaveBeenCalledWith('i1', 'acknowledged', undefined));
  });
  it('resolve with note calls the API with the note', async () => {
    (getIncident as any).mockResolvedValue(detail());
    (updateIncidentStatus as any).mockResolvedValue(detail({ status: 'resolved' }));
    renderAt();
    await waitFor(() => screen.getByRole('button', { name: /resolve/i }));
    fireEvent.change(screen.getByLabelText(/resolution note/i), { target: { value: 'contained' } });
    fireEvent.click(screen.getByRole('button', { name: /resolve/i }));
    await waitFor(() => expect(updateIncidentStatus).toHaveBeenCalledWith('i1', 'resolved', 'contained'));
  });
  it('shows resolution note and hides action buttons for a resolved incident', async () => {
    (getIncident as any).mockResolvedValue(detail({ status: 'resolved', resolvedBy: 'op@x.com', resolutionNote: 'was contained' }));
    renderAt();
    await waitFor(() => expect(screen.getByText(/was contained/)).toBeTruthy());
    expect(screen.queryByRole('button', { name: /acknowledge/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /resolve/i })).toBeNull();
  });
  it('renders a missing signal without an open link', async () => {
    (getIncident as any).mockResolvedValue(detail({
      signals: [{ kind: 'endpoint_alert', refId: 9, addedAt: 3, missing: true, title: 'Signal no longer available' }],
    }));
    renderAt();
    await waitFor(() => expect(screen.getByText(/Signal no longer available/)).toBeTruthy());
    expect(screen.queryByText(/open →/)).toBeNull();
  });
});
