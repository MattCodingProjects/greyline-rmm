import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useCompanyResource } from './useCompanyResource';

describe('useCompanyResource', () => {
  it('clears a previous load error once a later load succeeds', async () => {
    const loader = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(['ok']);
    const { result } = renderHook(() => useCompanyResource(loader, [], [] as string[], 'Could not load'));

    await waitFor(() => expect(result.current.error).toBe('Could not load'));

    // The panels render `error ? <error> : <data>`, so a stale error hides the
    // freshly-loaded rows entirely. Recovery has to clear it.
    await act(async () => { result.current.refresh(); });
    await waitFor(() => expect(result.current.data).toEqual(['ok']));
    expect(result.current.error).toBe('');
  });

  it('clears a stale error when the deps change to a new company', async () => {
    const loader = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(['b-rows']);
    const { result, rerender } = renderHook(
      ({ id }) => useCompanyResource(loader, [id], [] as string[], 'Could not load'),
      { initialProps: { id: 'co-A' } },
    );

    await waitFor(() => expect(result.current.error).toBe('Could not load'));

    // Company A's failure must not render as an error over company B's panel.
    rerender({ id: 'co-B' });
    await waitFor(() => expect(result.current.data).toEqual(['b-rows']));
    expect(result.current.error).toBe('');
  });
});
