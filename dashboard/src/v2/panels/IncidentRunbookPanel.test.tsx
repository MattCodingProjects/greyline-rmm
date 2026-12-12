import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen, fireEvent } from '@testing-library/dom';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../lib/ir', () => ({
  listIrTemplates: vi.fn(), getRunbookByIncident: vi.fn(), activateRunbook: vi.fn(),
  updateRunbookStep: vi.fn(), completeRunbook: vi.fn(), redraftNarrative: vi.fn(),
  approveNarrative: vi.fn(), updateRunbookMeta: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { toast } from 'sonner';
import { listIrTemplates, getRunbookByIncident, activateRunbook, updateRunbookStep, updateRunbookMeta, completeRunbook } from '../lib/ir';
import { IncidentRunbookPanel } from './IncidentRunbookPanel';

const incident = { id: 'inc-1', createdAt: 1000, signals: [{ kind: 'email_threat' }] };
const templates = [
  { id: 't-gen', name: 'Generic incident', incidentKindHint: 'generic', phases: [], isDefault: true, createdAt: 0, updatedAt: 0 },
  { id: 't-phish', name: 'Phishing / account compromise', incidentKindHint: 'phishing', phases: [], isDefault: true, createdAt: 0, updatedAt: 0 },
];
const runbook = {
  id: 'rb1', companyId: 'co', incidentId: 'inc-1', templateId: 't-phish', templateName: 'Phishing / account compromise',
  activatedBy: 'op', activatedAt: 1000, status: 'active', completedAt: null, completedBy: null,
  popiaFlag: false, recommendations: '',
  narrative: { draft: null, approved: null, approvedBy: null, approvedAt: null, model: null },
  phases: [{ title: 'Detection', targetOffsetMinutes: 0, completedAt: null, steps: [
    { title: 'Confirm the phish', description: '', status: 'pending', actor: null, at: null, note: null },
  ] }],
};

describe('IncidentRunbookPanel', () => {
  beforeEach(() => vi.clearAllMocks());
  it('offers activation with the suggested template when no runbook exists', async () => {
    (getRunbookByIncident as any).mockResolvedValue(null);
    (listIrTemplates as any).mockResolvedValue(templates);
    (activateRunbook as any).mockResolvedValue(runbook);
    render(<MemoryRouter><IncidentRunbookPanel incident={incident} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('button', { name: /activate runbook/i })).toBeInTheDocument());
    // email_threat signal → phishing template pre-selected
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('t-phish');
    fireEvent.click(screen.getByRole('button', { name: /activate runbook/i }));
    await waitFor(() => expect(activateRunbook).toHaveBeenCalledWith('inc-1', 't-phish'));
  });
  it('renders the checklist and marks a step done', async () => {
    (getRunbookByIncident as any).mockResolvedValue(runbook);
    (listIrTemplates as any).mockResolvedValue(templates);
    (updateRunbookStep as any).mockResolvedValue({ ...runbook, phases: [{ ...runbook.phases[0], steps: [{ ...runbook.phases[0].steps[0], status: 'done' }] }] });
    render(<MemoryRouter><IncidentRunbookPanel incident={incident} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Confirm the phish')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^done$/i }));
    await waitFor(() => expect(updateRunbookStep).toHaveBeenCalledWith('rb1', 0, 0, 'done', undefined));
  });
  it('keeps the skip-note UI open and surfaces an error when the skip call fails', async () => {
    (getRunbookByIncident as any).mockResolvedValue(runbook);
    (listIrTemplates as any).mockResolvedValue(templates);
    (updateRunbookStep as any).mockRejectedValue(new Error('conflict'));
    render(<MemoryRouter><IncidentRunbookPanel incident={incident} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Confirm the phish')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^skip$/i }));
    const noteInput = await screen.findByLabelText(/skip note/i);
    fireEvent.change(noteInput, { target: { value: 'client asked us to hold off' } });
    fireEvent.click(screen.getByRole('button', { name: /confirm skip/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByLabelText(/skip note/i)).toBeInTheDocument();
  });
  it('preserves an unsaved narrative edit when the POPIA checkbox mutation refreshes the runbook', async () => {
    const completedRb = {
      ...runbook, status: 'completed', completedAt: 2000, completedBy: 'op',
      narrative: { draft: 'AI draft text', approved: null, approvedBy: null, approvedAt: null, model: 'm' },
      phases: [{ ...runbook.phases[0], completedAt: 2000, steps: [{ ...runbook.phases[0].steps[0], status: 'done', actor: 'op', at: 2000 }] }],
    };
    (getRunbookByIncident as any).mockResolvedValue(completedRb);
    (listIrTemplates as any).mockResolvedValue(templates);
    (updateRunbookMeta as any).mockResolvedValue({ ...completedRb, popiaFlag: true });
    render(<MemoryRouter><IncidentRunbookPanel incident={incident} /></MemoryRouter>);
    const textarea = (await screen.findByLabelText(/narrative/i)) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toBe('AI draft text'));
    fireEvent.change(textarea, { target: { value: 'Operator is mid-edit of the story' } });
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(updateRunbookMeta).toHaveBeenCalled());
    expect(textarea.value).toBe('Operator is mid-edit of the story');
  });
  it('loads the fresh AI draft into an untouched box right after Complete runbook', async () => {
    const closedRunbook = {
      ...runbook,
      phases: [{ ...runbook.phases[0], steps: [{ ...runbook.phases[0].steps[0], status: 'done', actor: 'op', at: 1500 }] }],
    };
    const completedRb = {
      ...closedRunbook, status: 'completed', completedAt: 2000, completedBy: 'op',
      narrative: { draft: 'FRESH DRAFT', approved: null, approvedBy: null, approvedAt: null, model: 'm' },
    };
    (getRunbookByIncident as any).mockResolvedValue(closedRunbook);
    (listIrTemplates as any).mockResolvedValue(templates);
    (completeRunbook as any).mockResolvedValue(completedRb);
    render(<MemoryRouter><IncidentRunbookPanel incident={incident} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('button', { name: /complete runbook/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /complete runbook/i }));
    await waitFor(() => expect(completeRunbook).toHaveBeenCalledWith('rb1'));
    const textarea = (await screen.findByLabelText(/narrative/i)) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toBe('FRESH DRAFT'));
  });
});
