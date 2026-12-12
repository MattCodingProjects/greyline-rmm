import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen, fireEvent } from '@testing-library/dom';
vi.mock('../lib/securityFindings', () => ({ getScan: vi.fn(), updateFindingStatus: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { getScan, updateFindingStatus } from '../lib/securityFindings';
import { toast } from 'sonner';
import { SecurityFindingsList } from './SecurityFindingsList';

const scan = { id: 's1', companyId: 'co', company: 'Acme', scannedAt: 1000, riskScore: 90, riskLevel: 'HIGH', deviceCount: 1, newCount: 1, resolvedCount: 0,
  findings: [{ id: 'f1', fingerprint: 'fp', severity: 'CRITICAL', category: 'SECURITY', deviceIp: '10.0.0.1', title: 'vsftpd backdoor', message: 'm', recommendation: 'r', cveId: 'CVE-2011-2523', cvss: 10, triageAction: 'escalate', triageReason: 'rce', triageConfidence: 95, status: 'open', isNew: true }] };

describe('SecurityFindingsList', () => {
  beforeEach(() => vi.clearAllMocks());
  it('renders findings and PATCHes a status change', async () => {
    (getScan as any).mockResolvedValue(scan);
    (updateFindingStatus as any).mockResolvedValue({ ...scan.findings[0], status: 'in_progress' });
    render(<SecurityFindingsList scanId="s1" />);
    await waitFor(() => expect(screen.getByText('vsftpd backdoor')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /in progress/i }));
    await waitFor(() => expect(updateFindingStatus).toHaveBeenCalledWith('f1', 'in_progress'));
    expect(toast.success).toHaveBeenCalled();
  });
});
