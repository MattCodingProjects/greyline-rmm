import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen, fireEvent } from '@testing-library/dom';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../lib/training', () => ({
  listTrainingModules: vi.fn(), createTrainingModule: vi.fn(), updateTrainingModule: vi.fn(),
  deleteTrainingModule: vi.fn(), resetTrainingModules: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import * as AuthMod from '../providers/AuthProvider';
import { listTrainingModules, updateTrainingModule } from '../lib/training';
import { TrainingModulesView } from './TrainingModulesView';

const modules = [
  { id: 'm1', slug: 'phishing-recognition', title: 'Recognising phishing', summary: 'Spot and report phish.', isDefault: true, createdAt: 0, updatedAt: 0,
    sections: [{ heading: 'Why phishing works', body: 'Trust and urgency.' }] },
];

describe('TrainingModulesView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (listTrainingModules as any).mockResolvedValue(modules);
  });
  it('renders modules and lets an admin edit + save', async () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({ user: { email: 'a@x', role: 'admin' } } as any);
    (updateTrainingModule as any).mockResolvedValue({ ...modules[0], title: 'Renamed' });
    render(<MemoryRouter><TrainingModulesView /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Recognising phishing')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Recognising phishing'));
    const titleInput = await screen.findByLabelText(/module title/i);
    fireEvent.change(titleInput, { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: /save module/i }));
    await waitFor(() => expect(updateTrainingModule).toHaveBeenCalled());
    expect((updateTrainingModule as any).mock.calls[0][1].title).toBe('Renamed');
  });
  it('hides write controls for a non-admin operator', async () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({ user: { email: 'o@x', role: 'operator' } } as any);
    render(<MemoryRouter><TrainingModulesView /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Recognising phishing')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Recognising phishing'));
    await waitFor(() => expect(screen.getByText(/read-only/i)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /save module/i })).toBeNull();
  });
});
