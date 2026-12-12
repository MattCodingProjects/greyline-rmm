import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LoginView from './LoginView.jsx';
import * as auth from '../auth.js';

vi.mock('../auth.js', () => ({ login: vi.fn(), loginMfa: vi.fn() }));

describe('LoginView', () => {
  beforeEach(() => vi.clearAllMocks());

  it('logs in directly when MFA is not required', async () => {
    const user = userEvent.setup();
    auth.login.mockResolvedValue({ user: { email: 'a@b.com' } });
    const onLoggedIn = vi.fn();
    render(<LoginView onLoggedIn={onLoggedIn} />);
    await user.type(screen.getByLabelText(/email/i), 'a@b.com');
    await user.type(screen.getByLabelText(/password/i), 'pw');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    await waitFor(() => expect(onLoggedIn).toHaveBeenCalledWith({ email: 'a@b.com' }));
  });

  it('shows the code step and completes MFA login', async () => {
    const user = userEvent.setup();
    auth.login.mockResolvedValue({ mfaRequired: true, mfaToken: 'tok' });
    auth.loginMfa.mockResolvedValue({ user: { email: 'a@b.com' } });
    const onLoggedIn = vi.fn();
    render(<LoginView onLoggedIn={onLoggedIn} />);
    await user.type(screen.getByLabelText(/email/i), 'a@b.com');
    await user.type(screen.getByLabelText(/password/i), 'pw');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    const codeField = await screen.findByLabelText(/authentication code/i);
    await user.type(codeField, '123456');
    await user.click(screen.getByRole('button', { name: /verify/i }));
    await waitFor(() => expect(auth.loginMfa).toHaveBeenCalledWith('tok', '123456'));
    expect(onLoggedIn).toHaveBeenCalledWith({ email: 'a@b.com' });
  });

  it('shows an inline error on an invalid code without leaving the code step', async () => {
    const user = userEvent.setup();
    auth.login.mockResolvedValue({ mfaRequired: true, mfaToken: 'tok' });
    auth.loginMfa.mockRejectedValue(Object.assign(new Error('invalid code'), { status: 401 }));
    render(<LoginView onLoggedIn={vi.fn()} />);
    await user.type(screen.getByLabelText(/email/i), 'a@b.com');
    await user.type(screen.getByLabelText(/password/i), 'pw');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    await user.type(await screen.findByLabelText(/authentication code/i), '000000');
    await user.click(screen.getByRole('button', { name: /verify/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid code/i);
    expect(screen.getByLabelText(/authentication code/i)).toBeInTheDocument();
  });
});
