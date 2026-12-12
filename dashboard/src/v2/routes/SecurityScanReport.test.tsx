import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen } from '@testing-library/dom';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
vi.mock('../lib/securityFindings', () => ({ getReport: vi.fn() }));
import { getReport } from '../lib/securityFindings';
import { SecurityScanReport } from './SecurityScanReport';

const report = { scanId: 's1', company: 'Acme', scannedAt: 1000, riskScore: 90, riskLevel: 'HIGH', deviceCount: 13,
  counts: { critical: 1, warning: 0, info: 0 }, newCount: 1, resolvedCount: 0,
  findings: [{ severity: 'CRITICAL', category: 'SECURITY', deviceIp: '10.0.0.1', title: 'vsftpd backdoor', message: 'm', recommendation: 'r', status: 'open', isNew: true, triageAction: 'escalate' }] };

describe('SecurityScanReport', () => {
  beforeEach(() => vi.clearAllMocks());
  it('renders a branded report from the DTO', async () => {
    (getReport as any).mockResolvedValue(report);
    render(<MemoryRouter initialEntries={['/security/scans/s1/report']}><Routes><Route path="/security/scans/:id/report" element={<SecurityScanReport />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/Security Posture Report/i)).toBeInTheDocument());
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByText('vsftpd backdoor')).toBeInTheDocument();
  });
});
