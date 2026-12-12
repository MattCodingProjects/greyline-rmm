import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { diffFindings } = require('../security/diff.js');
const nf = (fp) => ({ fingerprint: fp, severity: 'WARNING', category: 'SECURITY', deviceIp: null, title: 't', message: 'm', recommendation: 'r', cveId: null, cvss: null });

describe('diffFindings', () => {
  it('classifies new/resolved/carried', () => {
    const prev = [{ fingerprint: 'a', status: 'in_progress', firstSeenAt: 111 }, { fingerprint: 'b', status: 'open', firstSeenAt: 111 }];
    const d = diffFindings(prev, [nf('a'), nf('c')]);
    expect([...d.newFingerprints]).toEqual(['c']);
    expect(d.resolvedFingerprints).toEqual(['b']);
    expect(d.carried.get('a')).toEqual({ status: 'in_progress', firstSeenAt: 111 });
  });
  it('everything new when no previous', () => {
    const d = diffFindings([], [nf('x'), nf('y')]);
    expect([...d.newFingerprints].sort()).toEqual(['x', 'y']);
    expect(d.resolvedFingerprints).toEqual([]);
  });
});
