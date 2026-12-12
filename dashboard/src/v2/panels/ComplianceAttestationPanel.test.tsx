import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen, fireEvent } from '@testing-library/dom';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../lib/compliance', () => ({ getAttestation: vi.fn(), saveAttestation: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { getAttestation, saveAttestation } from '../lib/compliance';
import { toast } from 'sonner';
import { ComplianceAttestationPanel } from './ComplianceAttestationPanel';

const att = { companyId: 'co', backupsTested: false, encryptionAtRest: false, mfaEnforced: false, awarenessTraining: false, notes: '', attestedBy: null, attestedAt: null };

describe('ComplianceAttestationPanel', () => {
  beforeEach(() => vi.clearAllMocks());
  it('loads attestation, toggles one, and saves', async () => {
    (getAttestation as any).mockResolvedValue(att);
    (saveAttestation as any).mockResolvedValue({ ...att, mfaEnforced: true, attestedBy: 'tech' });
    render(<MemoryRouter><ComplianceAttestationPanel companyId="co" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/Multi-factor authentication/i)).toBeInTheDocument());
    fireEvent.click(screen.getByLabelText(/Multi-factor authentication/i));
    fireEvent.click(screen.getByRole('button', { name: /save attestation/i }));
    await waitFor(() => expect(saveAttestation).toHaveBeenCalled());
    const arg = (saveAttestation as any).mock.calls[0][0];
    expect(arg.mfaEnforced).toBe(true);
    expect(toast.success).toHaveBeenCalled();
  });
});
