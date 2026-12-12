import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { screen, fireEvent } from '@testing-library/dom';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../lib/emailSecurity', () => ({ listEmailEvents: vi.fn(), markEmailEventReviewed: vi.fn(), ingestEmailPayload: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { listEmailEvents, markEmailEventReviewed } from '../lib/emailSecurity';
import { toast } from 'sonner';
import { EmailSecurityPanel } from './EmailSecurityPanel';

const events = [
  { id: 'e1', externalId: 'x1', type: 'phishing', severity: 'CRITICAL', sender: 'ceo@bad.local', recipient: 'finance@co', subject: 'Quick favour', action: 'delivered', detectedAt: 1000, provider: 'm365', triageClass: 'escalate', triageReason: 'CEO impersonation', triageConfidence: 95, reviewed: false },
  { id: 'e2', externalId: 'x2', type: 'spam', severity: 'INFO', sender: 'promo@x', recipient: 'info@co', subject: 'Sale', action: 'blocked', detectedAt: 900, provider: 'm365', triageClass: null, triageReason: null, triageConfidence: null, reviewed: false },
];

describe('EmailSecurityPanel', () => {
  beforeEach(() => vi.clearAllMocks());
  it('renders events and marks one reviewed', async () => {
    (listEmailEvents as any).mockResolvedValue(events);
    (markEmailEventReviewed as any).mockResolvedValue({ ...events[0], reviewed: true });
    render(<MemoryRouter><EmailSecurityPanel companyId="co" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Quick favour')).toBeInTheDocument());
    // Both seeded events are unreviewed, so two "Mark reviewed" buttons render;
    // the escalated event (e1) sorts first, so its button is the first match.
    fireEvent.click(screen.getAllByRole('button', { name: /mark reviewed/i })[0]);
    await waitFor(() => expect(markEmailEventReviewed).toHaveBeenCalledWith('e1'));
    expect(toast.success).toHaveBeenCalled();
  });
});
