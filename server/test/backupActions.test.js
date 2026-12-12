import { describe, it, expect } from 'vitest';
import { validateActionPayload } from '../middleware/validateActionPayload.js';

describe('backup action payload validation', () => {
  it('accepts backup_run with empty payload', () => {
    expect(validateActionPayload('backup_run', {})).toEqual({ ok: true });
  });
  it('accepts backup_check with empty payload', () => {
    expect(validateActionPayload('backup_check', {})).toEqual({ ok: true });
  });
});
