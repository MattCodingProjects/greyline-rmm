import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen, fireEvent } from '@testing-library/dom';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../lib/ir', () => ({
  listIrTemplates: vi.fn(), createIrTemplate: vi.fn(), updateIrTemplate: vi.fn(),
  deleteIrTemplate: vi.fn(), resetIrTemplates: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import * as AuthMod from '../providers/AuthProvider';
import { listIrTemplates, updateIrTemplate, deleteIrTemplate, resetIrTemplates } from '../lib/ir';
import { IrTemplatesView } from './IrTemplatesView';

const templates = [
  { id: 't1', name: 'Generic incident', incidentKindHint: 'generic', isDefault: true, createdAt: 0, updatedAt: 0,
    phases: [{ title: 'Detection', targetOffsetMinutes: 0, steps: [{ title: 'Confirm the alert is genuine', description: '' }] }] },
];

describe('IrTemplatesView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (listIrTemplates as any).mockResolvedValue(templates);
  });
  it('renders templates and lets an admin edit + save', async () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({ user: { email: 'a@x', role: 'admin' } } as any);
    (updateIrTemplate as any).mockResolvedValue({ ...templates[0], name: 'Renamed' });
    render(<MemoryRouter><IrTemplatesView /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Generic incident')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Generic incident'));
    const nameInput = await screen.findByLabelText(/template name/i);
    fireEvent.change(nameInput, { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: /save template/i }));
    await waitFor(() => expect(updateIrTemplate).toHaveBeenCalled());
    expect((updateIrTemplate as any).mock.calls[0][1].name).toBe('Renamed');
  });
  it('deletes a template only after the operator confirms the dialog', async () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({ user: { email: 'a@x', role: 'admin' } } as any);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    (deleteIrTemplate as any).mockResolvedValue({ deleted: true });
    render(<MemoryRouter><IrTemplatesView /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Generic incident')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Generic incident'));
    fireEvent.click(await screen.findByRole('button', { name: /delete template/i }));
    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() => expect(deleteIrTemplate).toHaveBeenCalledWith('t1'));
    confirmSpy.mockRestore();
  });
  it('does not delete the template when the confirm dialog is declined', async () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({ user: { email: 'a@x', role: 'admin' } } as any);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<MemoryRouter><IrTemplatesView /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Generic incident')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Generic incident'));
    fireEvent.click(await screen.findByRole('button', { name: /delete template/i }));
    expect(confirmSpy).toHaveBeenCalled();
    expect(deleteIrTemplate).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });
  it('resets defaults only after the operator confirms the dialog', async () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({ user: { email: 'a@x', role: 'admin' } } as any);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    (resetIrTemplates as any).mockResolvedValue(templates);
    render(<MemoryRouter><IrTemplatesView /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Generic incident')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /reset defaults/i }));
    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() => expect(resetIrTemplates).toHaveBeenCalled());
    confirmSpy.mockRestore();
  });
  it('hides write controls for a non-admin operator', async () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({ user: { email: 'o@x', role: 'operator' } } as any);
    render(<MemoryRouter><IrTemplatesView /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Generic incident')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Generic incident'));
    await waitFor(() => expect(screen.getByText(/read-only/i)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /save template/i })).toBeNull();
  });
});
