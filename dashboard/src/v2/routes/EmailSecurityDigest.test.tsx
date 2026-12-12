import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen } from '@testing-library/dom';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
vi.mock('../lib/emailSecurity', () => ({ getEmailDigest: vi.fn() }));
import { getEmailDigest } from '../lib/emailSecurity';
import { EmailSecurityDigest } from './EmailSecurityDigest';

const digest = { company: 'Acme', periodDays: 30, stats: { total: 12, blocked: 8, quarantined: 3, delivered: 1, escalated: 1 },
  notable: [{ externalId: 'x', type: 'phishing', severity: 'CRITICAL', sender: 'ceo@bad', recipient: 'finance@acme', subject: 'Quick favour', action: 'delivered', detectedAt: 1000, triageClass: 'escalate', triageReason: 'CEO impersonation', reviewed: false }] };

describe('EmailSecurityDigest', () => {
  beforeEach(() => vi.clearAllMocks());
  it('renders a branded digest from the DTO', async () => {
    (getEmailDigest as any).mockResolvedValue(digest);
    render(<MemoryRouter initialEntries={['/security/email/digest/co']}><Routes><Route path="/security/email/digest/:companyId" element={<EmailSecurityDigest />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/Email Security Digest/i)).toBeInTheDocument());
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByText('Quick favour')).toBeInTheDocument();
  });
});
