import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen, fireEvent } from '@testing-library/dom';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../lib/training', () => ({
  listTrainingModules: vi.fn(), listTrainingPacks: vi.fn(), createTrainingPack: vi.fn(),
  redraftPack: vi.fn(), approvePackNarrative: vi.fn(),
  listTrainingSessions: vi.fn(), recordTrainingSession: vi.fn(), deleteTrainingSession: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { listTrainingModules, listTrainingPacks, createTrainingPack, approvePackNarrative, listTrainingSessions, recordTrainingSession } from '../lib/training';
import { CustomerTrainingPanel } from './CustomerTrainingPanel';

const MODULES = [
  { id: 'm1', slug: 'phishing-recognition', title: 'Recognising phishing', summary: 'S', sections: [], isDefault: true, createdAt: 0, updatedAt: 0 },
  { id: 'm2', slug: 'passwords-mfa', title: 'Passwords & MFA', summary: 'S', sections: [], isDefault: true, createdAt: 0, updatedAt: 0 },
];
const SNAP = { periodDays: 90, generatedAt: 1, emailThreats: { total: 3, delivered: 1, blocked: 2, quarantined: 0, byType: {} }, vulnFindings: { open: 2, bySeverity: {}, scannedAt: null }, edrAlerts: { total: 0, active: 0, bySeverity: {} }, incidents: { opened: 0, critical: 0 } };
const DRAFT_PACK = {
  id: 'p1', createdBy: 'op@x', createdAt: 1, updatedAt: 1,
  modules: [{ slug: 'phishing-recognition', title: 'Recognising phishing', summary: 'S', sections: [] }],
  signalSnapshot: SNAP,
  narrative: { draft: { overview: 'AI draft overview', moduleIntros: { 'phishing-recognition': 'AI intro' } }, approved: null, approvedBy: null, approvedAt: null },
};

describe('CustomerTrainingPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (listTrainingModules as any).mockResolvedValue(MODULES);
    (listTrainingPacks as any).mockResolvedValue([]);
    (listTrainingSessions as any).mockResolvedValue([]);
  });
  it('creates a pack from the module picker', async () => {
    (createTrainingPack as any).mockResolvedValue(DRAFT_PACK);
    render(<MemoryRouter><CustomerTrainingPanel companyId="co-1" /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /new training pack/i }));
    await screen.findByText('Recognising phishing');
    fireEvent.click(screen.getByRole('button', { name: /create pack/i }));
    await waitFor(() => expect(createTrainingPack).toHaveBeenCalledWith('co-1', ['m1', 'm2'])); // all modules pre-checked
  });
  it('prefills the editor from the draft and approves an edited narrative', async () => {
    (listTrainingPacks as any).mockResolvedValue([DRAFT_PACK]);
    (approvePackNarrative as any).mockResolvedValue({ ...DRAFT_PACK, narrative: { ...DRAFT_PACK.narrative, approved: { overview: 'Edited', moduleIntros: {} }, approvedBy: 'op@x', approvedAt: 2 } });
    render(<MemoryRouter><CustomerTrainingPanel companyId="co-1" /></MemoryRouter>);
    fireEvent.click(await screen.findByText(/pack · /i));
    const overview = await screen.findByLabelText(/overview/i);
    expect((overview as HTMLTextAreaElement).value).toBe('AI draft overview');
    fireEvent.change(overview, { target: { value: 'Edited' } });
    fireEvent.click(screen.getByRole('button', { name: /approve narrative/i }));
    await waitFor(() => expect(approvePackNarrative).toHaveBeenCalled());
    expect((approvePackNarrative as any).mock.calls[0][1].overview).toBe('Edited');
  });
  it('shows "Open pack" only for an approved pack', async () => {
    const approved = { ...DRAFT_PACK, id: 'p2', narrative: { draft: null, approved: { overview: 'A', moduleIntros: {} }, approvedBy: 'x', approvedAt: 2 } };
    (listTrainingPacks as any).mockResolvedValue([DRAFT_PACK, approved]);
    render(<MemoryRouter><CustomerTrainingPanel companyId="co-1" /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByText(/pack · /i)).toHaveLength(2));
    const links = screen.getAllByText(/open pack/i);
    expect(links).toHaveLength(1);
    expect(links[0].closest('a')).toHaveAttribute('href', '/security/training/pack/p2');
  });
  it('records a delivery session', async () => {
    (recordTrainingSession as any).mockResolvedValue({ id: 's1', packId: null, deliveredAt: 1, topics: ['phishing'], audienceCount: 7, deliveredBy: 'op@x', notes: '', createdAt: 1 });
    render(<MemoryRouter><CustomerTrainingPanel companyId="co-1" /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /record delivery/i }));
    fireEvent.change(await screen.findByLabelText(/delivered on/i), { target: { value: '2026-07-01' } });
    fireEvent.change(screen.getByLabelText(/topics/i), { target: { value: 'phishing, MFA' } });
    fireEvent.change(screen.getByLabelText(/attendees/i), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: /save session/i }));
    await waitFor(() => expect(recordTrainingSession).toHaveBeenCalled());
    const arg = (recordTrainingSession as any).mock.calls[0][0];
    expect(arg.companyId).toBe('co-1');
    expect(arg.topics).toEqual(['phishing', 'MFA']);
    expect(arg.audienceCount).toBe(7);
  });
  it('clamps a same-day delivery date to now instead of local noon', async () => {
    (recordTrainingSession as any).mockResolvedValue({ id: 's1', packId: null, deliveredAt: 1, topics: [], audienceCount: 3, deliveredBy: 'op@x', notes: '', createdAt: 1 });
    render(<MemoryRouter><CustomerTrainingPanel companyId="co-1" /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /record delivery/i }));
    const d = new Date();
    const todayLocal = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    fireEvent.change(await screen.findByLabelText(/delivered on/i), { target: { value: todayLocal } });
    fireEvent.change(screen.getByLabelText(/attendees/i), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: /save session/i }));
    await waitFor(() => expect(recordTrainingSession).toHaveBeenCalled());
    const arg = (recordTrainingSession as any).mock.calls[0][0];
    expect(arg.deliveredAt).toBeLessThanOrEqual(Date.now());
  });
});
