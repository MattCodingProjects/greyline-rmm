import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ActionPanel from './ActionPanel';
import * as api from '../api';

describe('ActionPanel high-blast confirmation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'getActionMeta').mockResolvedValue({
      iisreset: { blastRadius: 'high', reversible: false, summary: 'Restarts ALL IIS' },
      disk_usage: { blastRadius: 'low', readOnly: true, summary: 'Reports disk usage' },
    });
  });

  it('requires confirmation before dispatching a high-blast action', async () => {
    const dispatch = vi.spyOn(api, 'dispatchAction').mockResolvedValue({ actionId: 'a1', status: 'sent' });
    render(<ActionPanel clientId="dev-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /iisreset/i }));
    // confirm modal appears; dispatch not yet called
    expect(dispatch).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: /confirm/i }));
    await waitFor(() => expect(dispatch).toHaveBeenCalled());
  });

  it('dispatches a low-blast action immediately without confirmation', async () => {
    const dispatch = vi.spyOn(api, 'dispatchAction').mockResolvedValue({ actionId: 'a2', status: 'sent' });
    render(<ActionPanel clientId="dev-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /disk_usage/i }));
    await waitFor(() => expect(dispatch).toHaveBeenCalled());
  });

  it('shows action summary next to each action button', async () => {
    vi.spyOn(api, 'dispatchAction').mockResolvedValue({ actionId: 'a3', status: 'sent' });
    render(<ActionPanel clientId="dev-1" />);
    expect(await screen.findByText(/restarts all iis/i)).toBeInTheDocument();
  });

  it('shows irreversibility warning in the confirm modal', async () => {
    vi.spyOn(api, 'dispatchAction').mockResolvedValue({ actionId: 'a4', status: 'sent' });
    render(<ActionPanel clientId="dev-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /iisreset/i }));
    expect(await screen.findByText(/irreversible/i)).toBeInTheDocument();
  });

  it('cancels the confirmation and does not dispatch', async () => {
    const dispatch = vi.spyOn(api, 'dispatchAction').mockResolvedValue({ actionId: 'a5', status: 'sent' });
    render(<ActionPanel clientId="dev-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /iisreset/i }));
    await screen.findByRole('button', { name: /confirm/i });
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /confirm/i })).not.toBeInTheDocument());
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('ActionPanel payload form', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'getActionMeta').mockResolvedValue({
      restart_app: { blastRadius: 'low', reversible: true, summary: 'Restarts an application' },
      restart_service_tree: { blastRadius: 'high', reversible: true, summary: 'Restarts a service and its dependents' },
    });
  });

  it('opens a payload form instead of dispatching an empty payload', async () => {
    const dispatch = vi.spyOn(api, 'dispatchAction').mockResolvedValue({ actionId: 'p1', status: 'sent' });
    render(<ActionPanel clientId="dev-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /restart_app/i }));
    // a form should appear; nothing dispatched yet
    expect(dispatch).not.toHaveBeenCalled();
    const field = await screen.findByLabelText(/app name/i);
    fireEvent.change(field, { target: { value: 'Google Chrome' } });
    fireEvent.click(screen.getByRole('button', { name: /execute/i }));
    await waitFor(() => expect(dispatch).toHaveBeenCalledWith('dev-1', 'restart_app', { app: 'Google Chrome' }));
  });

  it('disables submit until a required field is filled', async () => {
    vi.spyOn(api, 'dispatchAction').mockResolvedValue({ actionId: 'p1b', status: 'sent' });
    render(<ActionPanel clientId="dev-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /restart_app/i }));
    await screen.findByLabelText(/app name/i);
    expect(screen.getByRole('button', { name: /execute/i })).toBeDisabled();
  });

  it('routes a high-blast payload action through the confirm modal after the form', async () => {
    const dispatch = vi.spyOn(api, 'dispatchAction').mockResolvedValue({ actionId: 'p2', status: 'sent' });
    render(<ActionPanel clientId="dev-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /restart_service_tree/i }));
    const field = await screen.findByLabelText(/service name/i);
    fireEvent.change(field, { target: { value: 'W3SVC' } });
    fireEvent.click(screen.getByRole('button', { name: /execute/i }));
    // form submitted → high-blast confirm modal; still not dispatched
    expect(dispatch).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: /confirm/i }));
    await waitFor(() => expect(dispatch).toHaveBeenCalledWith('dev-1', 'restart_service_tree', { name: 'W3SVC' }));
  });
});
