import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen, fireEvent } from '@testing-library/dom';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../lib/edrSecurity', () => ({ listEdrAlerts: vi.fn(), markEdrAlertReviewed: vi.fn(), ingestEdrPayload: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { listEdrAlerts, markEdrAlertReviewed, ingestEdrPayload } from '../lib/edrSecurity';
import { toast } from 'sonner';
import { EdrAlertsPanel } from './EdrAlertsPanel';

const alerts = [
  { id: 'a1', externalId: 'da-1', title: 'Ransomware behavior detected', category: 'ransomware', severity: 'CRITICAL', vendorSeverity: 'medium', status: 'active', deviceName: 'ws-reception', deviceIp: '10.0.0.21', user: 'thandi@demo.co', detectedAt: 1000, provider: 'defender', triageClass: 'escalate', triageReason: 'Active ransomware', triageConfidence: 95, reviewed: false },
  { id: 'a2', externalId: 'da-3', title: 'Definition update completed', category: 'informational', severity: 'INFO', vendorSeverity: 'informational', status: 'active', deviceName: 'ws-sales', deviceIp: '', user: '', detectedAt: 900, provider: 'defender', triageClass: null, triageReason: null, triageConfidence: null, reviewed: false },
];

describe('EdrAlertsPanel', () => {
  beforeEach(() => vi.clearAllMocks());
  it('renders alerts and marks one reviewed', async () => {
    (listEdrAlerts as any).mockResolvedValue(alerts);
    (markEdrAlertReviewed as any).mockResolvedValue({ ...alerts[0], reviewed: true });
    render(<MemoryRouter><EdrAlertsPanel companyId="co" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Ransomware behavior detected')).toBeInTheDocument());
    expect(screen.getByText(/ws-reception/)).toBeInTheDocument();
    // The escalated alert sorts first, so its button is the first match.
    fireEvent.click(screen.getAllByRole('button', { name: /mark reviewed/i })[0]);
    await waitFor(() => expect(markEdrAlertReviewed).toHaveBeenCalledWith('a1'));
    expect(toast.success).toHaveBeenCalled();
  });
  it('shows the empty state', async () => {
    (listEdrAlerts as any).mockResolvedValue([]);
    render(<MemoryRouter><EdrAlertsPanel companyId="co" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/no edr alerts recorded yet/i)).toBeInTheDocument());
  });
  it('reports re-syncs and re-activations in the upload toast', async () => {
    (listEdrAlerts as any).mockResolvedValue(alerts);
    (ingestEdrPayload as any).mockResolvedValue({ total: 0, active: 0, resolvedOnUpload: 0, escalated: 0, resynced: 3, reactivated: 1 });
    const { container } = render(<MemoryRouter><EdrAlertsPanel companyId="co" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Ransomware behavior detected')).toBeInTheDocument());
    const file = new File(['{}'], 'export.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => '{"provider":"defender","alerts":[]}' });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [file] });
    fireEvent.change(input);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const msg = (toast.success as any).mock.calls[0][0] as string;
    expect(msg).toMatch(/3 re-synced/);
    expect(msg).toMatch(/1 re-activated/);
  });
  it('omits the re-sync counts from the toast when there are none', async () => {
    (listEdrAlerts as any).mockResolvedValue(alerts);
    (ingestEdrPayload as any).mockResolvedValue({ total: 4, active: 4, resolvedOnUpload: 0, escalated: 2, resynced: 0, reactivated: 0 });
    const { container } = render(<MemoryRouter><EdrAlertsPanel companyId="co" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Ransomware behavior detected')).toBeInTheDocument());
    const file = new File(['{}'], 'export.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => '{"provider":"defender","alerts":[]}' });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [file] });
    fireEvent.change(input);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const msg = (toast.success as any).mock.calls[0][0] as string;
    expect(msg).toBe('Ingested 4 alerts · 2 escalated');
  });
});
