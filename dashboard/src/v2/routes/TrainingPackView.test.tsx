import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen } from '@testing-library/dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
vi.mock('../lib/training', () => ({ getTrainingPackDoc: vi.fn() }));
import { getTrainingPackDoc } from '../lib/training';
import { TrainingPackView } from './TrainingPackView';

const DOC = {
  company: 'Demo Client Co', createdAt: 1750000000000, approvedAt: 1750000001000, generatedAt: 1750000002000,
  snapshot: {
    periodDays: 90, generatedAt: 1750000000000,
    emailThreats: { total: 12, delivered: 3, blocked: 9, quarantined: 0, byType: { phishing: 12 } },
    vulnFindings: { open: 4, bySeverity: { CRITICAL: 1, WARNING: 3, INFO: 0 }, scannedAt: 1749000000000 },
    edrAlerts: { total: 2, active: 1, bySeverity: { HIGH: 2 } },
    incidents: { opened: 1, critical: 0 },
  },
  overview: 'Your team saw 12 phishing attempts this quarter.',
  modules: [
    { slug: 'phishing-recognition', title: 'Recognising phishing', summary: 'Spot and report phish.', intro: 'Three reached inboxes here.', sections: [{ heading: 'Why phishing works', body: 'Trust and urgency.' }] },
    { slug: 'passwords-mfa', title: 'Passwords & MFA', summary: 'S', intro: null, sections: [] },
  ],
  sessions: [{ deliveredAt: 1749500000000, topics: ['phishing'], audienceCount: 9, deliveredBy: 'op@x' }],
};

function renderAt(packId: string) {
  return render(
    <MemoryRouter initialEntries={[`/security/training/pack/${packId}`]}>
      <Routes><Route path="/security/training/pack/:packId" element={<TrainingPackView />} /></Routes>
    </MemoryRouter>
  );
}

describe('TrainingPackView', () => {
  beforeEach(() => vi.clearAllMocks());
  it('renders the branded pack: threat picture, approved narrative, modules, delivery history, honesty footer', async () => {
    (getTrainingPackDoc as any).mockResolvedValue(DOC);
    renderAt('p1');
    await waitFor(() => expect(screen.getByText('Demo Client Co')).toBeInTheDocument());
    expect(getTrainingPackDoc).toHaveBeenCalledWith('p1');
    expect(screen.getByText(/Your team saw 12 phishing attempts/)).toBeInTheDocument();
    expect(screen.getByText('Recognising phishing')).toBeInTheDocument();
    expect(screen.getByText(/Three reached inboxes here/)).toBeInTheDocument();
    expect(screen.getByText(/Why phishing works/)).toBeInTheDocument();
    expect(screen.getByText(/9 attendees/)).toBeInTheDocument();
    expect(screen.getByText(/not a certification of staff competence/i)).toBeInTheDocument();
  });
  it('renders honest zero-states', async () => {
    (getTrainingPackDoc as any).mockResolvedValue({
      ...DOC, overview: null, sessions: [],
      snapshot: { ...DOC.snapshot, emailThreats: { total: 0, delivered: 0, blocked: 0, quarantined: 0, byType: {} }, vulnFindings: { open: 0, bySeverity: {}, scannedAt: null }, edrAlerts: { total: 0, active: 0, bySeverity: {} }, incidents: { opened: 0, critical: 0 } },
    });
    renderAt('p1');
    await waitFor(() => expect(screen.getByText('Demo Client Co')).toBeInTheDocument());
    expect(screen.getAllByText(/no recorded events in this period/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/no deliveries recorded yet/i)).toBeInTheDocument();
  });
  it('shows an error state when the doc cannot load (e.g. unapproved 409)', async () => {
    (getTrainingPackDoc as any).mockRejectedValue(new Error('HTTP 409'));
    renderAt('p1');
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
  });
});
