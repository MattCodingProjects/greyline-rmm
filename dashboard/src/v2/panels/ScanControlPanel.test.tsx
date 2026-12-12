import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen, fireEvent } from '@testing-library/dom';
vi.mock('../lib/scanning', () => ({ getScanConfig: vi.fn(), updateScanProfile: vi.fn(), scanNow: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { getScanConfig, updateScanProfile, scanNow } from '../lib/scanning';
import { toast } from 'sonner';
import { ScanControlPanel } from './ScanControlPanel';

const baseProfile = {
  enabled: false,
  approvedRanges: [] as string[],
  schedule: { cadence: 'off' as const, hour: 2 },
  intensity: 'light' as const,
};

const subnets = [
  { clientId: 'c1', cidr: '10.0.0.0/24', ifaceName: 'eth0', ifaceDesc: 'LAN', ipCount: 50, reportedAt: Date.now() },
];

function mockConfig(overrides: { profile?: typeof baseProfile; discoveredSubnets?: typeof subnets; lastScan?: any } = {}) {
  (getScanConfig as any).mockResolvedValue({
    profile: overrides.profile ?? baseProfile,
    discoveredSubnets: overrides.discoveredSubnets ?? subnets,
    lastScan: overrides.lastScan ?? null,
  });
}

describe('ScanControlPanel', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders discovered subnets and approves the checked scope', async () => {
    mockConfig();
    (updateScanProfile as any).mockResolvedValue({ ...baseProfile, approvedRanges: ['10.0.0.0/24'] });
    render(<ScanControlPanel companyId="co-A" />);
    await waitFor(() => expect(screen.getByText(/10\.0\.0\.0\/24/)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('checkbox', { name: /10\.0\.0\.0\/24/i }));
    fireEvent.click(screen.getByRole('button', { name: /approve scope/i }));

    await waitFor(() =>
      expect(updateScanProfile).toHaveBeenCalledWith('co-A', { approvedRanges: ['10.0.0.0/24'] }),
    );
  });

  it('disables "Scan now" when there are no approved ranges', async () => {
    mockConfig({ profile: { ...baseProfile, enabled: true, approvedRanges: [] } });
    render(<ScanControlPanel companyId="co-A" />);
    await waitFor(() => expect(screen.getByRole('button', { name: /scan now/i })).toBeDisabled());
  });

  it('disables "Scan now" when scanning is disabled (master switch) even with approved ranges', async () => {
    mockConfig({ profile: { ...baseProfile, enabled: false, approvedRanges: ['10.0.0.0/24'] } });
    render(<ScanControlPanel companyId="co-A" />);
    await waitFor(() => expect(screen.getByRole('button', { name: /scan now/i })).toBeDisabled());
  });

  it('enables "Scan now" and dispatches a scan for the first approved range', async () => {
    mockConfig({ profile: { ...baseProfile, enabled: true, approvedRanges: ['10.0.0.0/24', '10.0.1.0/24'] } });
    (scanNow as any).mockResolvedValue({ dispatched: true, agents: 2 });
    render(<ScanControlPanel companyId="co-A" />);
    await waitFor(() => expect(screen.getByRole('button', { name: /scan now/i })).not.toBeDisabled());

    fireEvent.click(screen.getByRole('button', { name: /scan now/i }));

    await waitFor(() => expect(scanNow).toHaveBeenCalledWith('co-A', '10.0.0.0/24'));
    expect(toast.success).toHaveBeenCalled();
  });

  it('calls updateScanProfile with the enable flag when the master toggle is used', async () => {
    mockConfig();
    (updateScanProfile as any).mockResolvedValue({ ...baseProfile, enabled: true });
    render(<ScanControlPanel companyId="co-A" />);
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: /enable network scanning/i })).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('checkbox', { name: /enable network scanning/i }));

    await waitFor(() => expect(updateScanProfile).toHaveBeenCalledWith('co-A', { enabled: true }));
  });

  it('renders the last-scan status when present', async () => {
    mockConfig({ lastScan: { clientId: 'c1', status: 'completed', detail: '12 hosts scanned', at: 1700000000000 } });
    render(<ScanControlPanel companyId="co-A" />);
    await waitFor(() => expect(screen.getByText(/completed/i)).toBeInTheDocument());
    expect(screen.getByText(/12 hosts scanned/i)).toBeInTheDocument();
  });

  it('renders a "no scans yet" line when there is no last scan', async () => {
    mockConfig();
    render(<ScanControlPanel companyId="co-A" />);
    await waitFor(() => expect(screen.getByText(/no scans yet/i)).toBeInTheDocument());
  });
});
