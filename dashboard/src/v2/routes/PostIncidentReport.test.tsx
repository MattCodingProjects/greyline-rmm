import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen } from '@testing-library/dom';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
vi.mock('../lib/ir', () => ({ getIrReport: vi.fn() }));
import { getIrReport } from '../lib/ir';
import { PostIncidentReport } from './PostIncidentReport';

const report = {
  company: 'Acme', incident: { id: 'i1', title: 'Ransomware — ws-1', severity: 'CRITICAL' },
  detectionAt: 1752940800000, completedAt: 1752969600000,
  timeline: [
    { title: 'Detection', targetOffsetMinutes: 0, completedAt: 1752940900000, actualOffsetMinutes: 2, applicable: true },
    { title: 'Containment', targetOffsetMinutes: 15, completedAt: null, actualOffsetMinutes: null, applicable: false },
    { title: 'Triage & scope', targetOffsetMinutes: 60, completedAt: null, actualOffsetMinutes: null, applicable: true },
    { title: 'Eradication', targetOffsetMinutes: 240, completedAt: null, actualOffsetMinutes: 250, applicable: true },
  ],
  phases: [{ title: 'Detection', targetOffsetMinutes: 0, completedAt: 1752940900000, steps: [
    { title: 'Confirm alert', description: '', status: 'done', actor: 'op@x', at: 1752940900000, note: null },
    { title: 'Extra step', description: '', status: 'skipped', actor: 'op@x', at: 1752940900000, note: 'covered by monitoring' },
  ] }],
  narrative: 'The approved story.',
  signals: [{ kind: 'edr_alert', title: 'Ransomware behavior detected — ws-1', severity: 'CRITICAL', occurredAt: 1752940800000, missing: false }],
  recommendations: 'Enable MFA.', popia: { guidance: 'Section 22 … This is not legal advice.' }, generatedAt: 1753000000000,
};

describe('PostIncidentReport', () => {
  it('renders the honest timeline, approved narrative, skip reasons, and POPIA guidance', async () => {
    (getIrReport as any).mockResolvedValue(report);
    render(
      <MemoryRouter initialEntries={['/security/ir/report/rb1']}>
        <Routes><Route path="/security/ir/report/:runbookId" element={<PostIncidentReport />} /></Routes>
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByText('Post-Incident Report')).toBeInTheDocument());
    expect(screen.getByText('The approved story.')).toBeInTheDocument();
    expect(screen.getByText(/not applicable/i)).toBeInTheDocument();      // inapplicable phase, no fabricated time
    expect(screen.getByText(/no time recorded/i)).toBeInTheDocument();    // applicable but no actual recorded, no fabricated time
    expect(screen.getByText(/covered by monitoring/)).toBeInTheDocument(); // skip reason surfaces
    expect(screen.getByText(/not legal advice/i)).toBeInTheDocument();     // POPIA framing
  });
  it('renders distinct target/actual labels (not both "T+4 hr") when actual exceeds target within the same hour bucket', async () => {
    (getIrReport as any).mockResolvedValue(report);
    render(
      <MemoryRouter initialEntries={['/security/ir/report/rb1']}>
        <Routes><Route path="/security/ir/report/:runbookId" element={<PostIncidentReport />} /></Routes>
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByText('Eradication')).toBeInTheDocument());
    expect(screen.getByText('T+4 hr')).toBeInTheDocument();          // target 240 min, exact hour
    expect(screen.getByText('T+4 hr 10 min')).toBeInTheDocument();   // actual 250 min, not exact — distinct label
    expect(screen.getAllByText('Exceeded').length).toBeGreaterThan(0);
  });
  it('shows an error state when the report cannot load', async () => {
    (getIrReport as any).mockRejectedValue(new Error('HTTP 409'));
    render(
      <MemoryRouter initialEntries={['/security/ir/report/rb1']}>
        <Routes><Route path="/security/ir/report/:runbookId" element={<PostIncidentReport />} /></Routes>
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
  });
});
