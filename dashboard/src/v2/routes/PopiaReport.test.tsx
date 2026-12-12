import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen } from '@testing-library/dom';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
vi.mock('../lib/compliance', () => ({ getPopiaReport: vi.fn() }));
import { getPopiaReport } from '../lib/compliance';
import { PopiaReport } from './PopiaReport';

const report = { company: 'Acme', generatedAt: 1000, posture: 'Needs attention', tally: { met: 5, partial: 1, gap: 2 },
  attestedBy: 'tech', attestedAt: 1000,
  controls: [{ area: 'Vulnerability & patch management', popiaBasis: 'S19', source: 'auto', status: 'gap', evidence: '2 critical findings', recommendation: 'Remediate criticals' }] };

describe('PopiaReport', () => {
  beforeEach(() => vi.clearAllMocks());
  it('renders a branded POPIA report from the DTO with the disclaimer', async () => {
    (getPopiaReport as any).mockResolvedValue(report);
    render(<MemoryRouter initialEntries={['/security/compliance/popia/co']}><Routes><Route path="/security/compliance/popia/:companyId" element={<PopiaReport />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/POPIA/i)).toBeInTheDocument());
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByText(/Vulnerability & patch management/i)).toBeInTheDocument();
    expect(screen.getByText(/not a legal compliance certification/i)).toBeInTheDocument();
  });
});
