import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { KillSwitchPanel } from './KillSwitchPanel';
import * as api from '../../api';

describe('KillSwitchPanel', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('shows the active-halt banner when fleet is halted', async () => {
    vi.spyOn(api, 'getDispatchHalt').mockResolvedValue({
      fleet: { halted: true, by: 'matt', at: 'now', reason: 'incident' },
      companies: {},
      clients: {},
    });
    render(<KillSwitchPanel />);
    expect(await screen.findByText(/dispatch halted/i)).toBeInTheDocument();
  });

  it('flips the fleet halt when toggled', async () => {
    vi.spyOn(api, 'getDispatchHalt').mockResolvedValue({
      fleet: { halted: false },
      companies: {},
      clients: {},
    });
    const setSpy = vi.spyOn(api, 'setDispatchHalt').mockResolvedValue({
      state: { fleet: { halted: true }, companies: {}, clients: {} },
    });
    render(<KillSwitchPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /halt all dispatch/i }));
    await waitFor(() =>
      expect(setSpy).toHaveBeenCalledWith({
        scope: 'fleet',
        halted: true,
        reason: expect.any(String),
      }),
    );
  });
});
