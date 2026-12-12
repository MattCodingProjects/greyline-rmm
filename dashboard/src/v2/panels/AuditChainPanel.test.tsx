import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AuditChainPanel } from './AuditChainPanel';
import * as api from '../../api';

const OK = {
  internal: { ok: true, brokenAtSeq: null },
  anchored: { ok: true, configured: true, source: 'psr', checked: 12, reason: null, tamperAtSeq: null },
};

describe('AuditChainPanel', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('shows verified+anchored status', async () => {
    vi.spyOn(api, 'verifyAudit').mockResolvedValue(OK);
    render(<AuditChainPanel />);
    expect(await screen.findByText(/anchored to PSR \(12 anchors checked\)/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /attest checkpoint/i })).not.toBeInTheDocument();
  });

  it('shows unconfigured status', async () => {
    vi.spyOn(api, 'verifyAudit').mockResolvedValue({
      internal: { ok: true, brokenAtSeq: null },
      anchored: { ok: true, configured: false, source: 'none', checked: 0, reason: 'not configured', tamperAtSeq: null },
    });
    render(<AuditChainPanel />);
    expect(await screen.findByText(/anchoring not configured/i)).toBeInTheDocument();
  });

  it('shows degraded suffix when source is local', async () => {
    vi.spyOn(api, 'verifyAudit').mockResolvedValue({
      ...OK, anchored: { ...OK.anchored, source: 'local', checked: 3 },
    });
    render(<AuditChainPanel />);
    expect(await screen.findByText(/degraded \(PSR unreachable\)/i)).toBeInTheDocument();
  });

  it('shows internal tamper with priority over anchored state', async () => {
    vi.spyOn(api, 'verifyAudit').mockResolvedValue({
      internal: { ok: false, brokenAtSeq: 42 },
      anchored: { ...OK.anchored, ok: false, quarantine: true },
    });
    render(<AuditChainPanel />);
    expect(await screen.findByText(/TAMPER: internal chain broken at seq 42/i)).toBeInTheDocument();
  });

  it('shows anchored tamper reason', async () => {
    vi.spyOn(api, 'verifyAudit').mockResolvedValue({
      ...OK,
      anchored: { ...OK.anchored, ok: false, reason: 'rewritten prefix: head-hash mismatch', tamperAtSeq: 55 },
    });
    render(<AuditChainPanel />);
    expect(await screen.findByText(/TAMPER: rewritten prefix: head-hash mismatch at seq 55/i)).toBeInTheDocument();
  });

  it('quarantine: shows attest flow, confirm-gated, success re-verifies', async () => {
    const QUAR = {
      ...OK,
      anchored: { ...OK.anchored, ok: false, quarantine: true, shape: 'no anchors above the boundary (collapse-at-top shape)', reason: 'checkpoint awaiting operator attestation', tamperAtSeq: 21 },
    };
    const verify = vi.spyOn(api, 'verifyAudit')
      .mockResolvedValueOnce(QUAR)   // initial load
      .mockResolvedValueOnce(OK);    // re-verify after attest
    const attest = vi.spyOn(api, 'attestCheckpoint').mockResolvedValue({ attested: true, droppedThrough: 21, droppedHash: 'ab' });
    render(<AuditChainPanel />);
    expect(await screen.findByText(/awaiting operator attestation/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /attest checkpoint/i }));
    expect(attest).not.toHaveBeenCalled();                       // confirm gate
    expect(screen.getByText(/blesses the current chain boundary/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /confirm attest/i }));
    await waitFor(() => expect(attest).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(verify).toHaveBeenCalledTimes(2)); // re-verify
    expect(await screen.findByText(/anchored to PSR/i)).toBeInTheDocument();
  });

  it('quarantine: attest error is surfaced inline, state preserved', async () => {
    const QUAR = {
      ...OK,
      anchored: { ...OK.anchored, ok: false, quarantine: true, reason: 'checkpoint awaiting operator attestation', tamperAtSeq: 21 },
    };
    vi.spyOn(api, 'verifyAudit').mockResolvedValue(QUAR);
    vi.spyOn(api, 'attestCheckpoint').mockRejectedValue(new Error('PSR attest failed: HTTP 502'));
    render(<AuditChainPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /attest checkpoint/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm attest/i }));
    expect(await screen.findByText(/PSR attest failed/i)).toBeInTheDocument();
    expect(screen.getByText(/awaiting operator attestation/i)).toBeInTheDocument();
  });

  it('verify-now refetches; details expand', async () => {
    const verify = vi.spyOn(api, 'verifyAudit').mockResolvedValue(OK);
    render(<AuditChainPanel />);
    await screen.findByText(/anchored to PSR/i);
    fireEvent.click(screen.getByRole('button', { name: /verify now/i }));
    await waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: /details/i }));
    expect(screen.getByText(/source/i)).toBeInTheDocument();
    expect(screen.getByText(/psr/)).toBeInTheDocument();
  });
});
