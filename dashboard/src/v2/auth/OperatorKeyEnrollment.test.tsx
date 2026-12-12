import { it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { OperatorKeyEnrollment } from './OperatorKeyEnrollment';

vi.mock('../lib/operatorSigning', () => ({
  isSigningSupported: () => true,
  enrollKey: vi.fn(async () => ({ keyId: 'op1', pub: 'PUB' })),
  getEnrolledKey: vi.fn(async () => null),
  clearEnrolledKey: vi.fn(async () => {}),
}));

vi.mock('../../api', () => ({
  api: {
    get: vi.fn(async () => []),
    post: vi.fn(async () => ({ keyId: 'op1' })),
    del: vi.fn(async () => ({ ok: true })),
  },
}));

beforeEach(() => vi.clearAllMocks());

// Server now requires an MFA step-up on signing-key enrollment (pentest B1) — the
// UI must collect a current authenticator code and send it as mfaCode.
it('enrolls with an MFA code and posts it alongside the public key', async () => {
  const { api } = await import('../../api');
  render(<OperatorKeyEnrollment />);
  const code = await screen.findByPlaceholderText(/6-digit code/i);
  fireEvent.change(code, { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: /enroll this browser/i }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith(
    '/api/auth/signing-keys',
    expect.objectContaining({ keyId: 'op1', pub: 'PUB', mfaCode: '123456' }),
  ));
});

it('does not enroll (no key generation, no POST) when the MFA code is missing', async () => {
  const signing = await import('../lib/operatorSigning');
  const { api } = await import('../../api');
  render(<OperatorKeyEnrollment />);
  fireEvent.click(await screen.findByRole('button', { name: /enroll this browser/i }));
  await waitFor(() => expect(screen.getByText(/enter your current.*authenticator code/i)).toBeTruthy());
  expect(signing.enrollKey).not.toHaveBeenCalled();
  expect(api.post).not.toHaveBeenCalled();
});

// Server now requires the same MFA step-up on revoke — the UI must collect the code
// and send it as mfaCode, and must not call DELETE without one.
it('revokes with an MFA code and sends it to DELETE', async () => {
  const { api } = await import('../../api');
  (api.get as ReturnType<typeof vi.fn>).mockResolvedValue([{ keyId: 'op1', label: 'Chrome' }]);
  render(<OperatorKeyEnrollment />);
  const code = await screen.findByPlaceholderText(/6-digit code/i);
  fireEvent.change(code, { target: { value: '654321' } });
  fireEvent.click(await screen.findByRole('button', { name: /revoke/i }));
  await waitFor(() => expect(api.del).toHaveBeenCalledWith(
    '/api/auth/signing-keys/op1',
    expect.objectContaining({ mfaCode: '654321' }),
  ));
});

it('does not revoke (no DELETE) when the MFA code is missing', async () => {
  const { api } = await import('../../api');
  (api.get as ReturnType<typeof vi.fn>).mockResolvedValue([{ keyId: 'op1', label: 'Chrome' }]);
  render(<OperatorKeyEnrollment />);
  fireEvent.click(await screen.findByRole('button', { name: /revoke/i }));
  await waitFor(() => expect(screen.getByText(/enter your current.*authenticator code.*revoke/i)).toBeTruthy());
  expect(api.del).not.toHaveBeenCalled();
});
