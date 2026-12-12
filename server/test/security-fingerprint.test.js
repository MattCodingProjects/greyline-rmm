import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { fingerprint, extractCve, extractCvss, deriveTitle } = require('../security/fingerprint.js');

describe('fingerprint helpers', () => {
  it('is stable and differs on different inputs', () => {
    expect(fingerprint('10.0.0.1', 'SECURITY', 'x')).toBe(fingerprint('10.0.0.1', 'SECURITY', 'x'));
    expect(fingerprint('10.0.0.1', 'SECURITY', 'x')).not.toBe(fingerprint('10.0.0.2', 'SECURITY', 'x'));
    expect(fingerprint('10.0.0.1', 'SECURITY', 'x')).toMatch(/^[a-f0-9]{64}$/);
  });
  it('extracts CVE and CVSS', () => {
    expect(extractCve('CVE-2011-2523 affects vsftpd')).toBe('CVE-2011-2523');
    expect(extractCve('no cve')).toBeNull();
    expect(extractCvss('Replace. (CVSS 10.0)')).toBe(10.0);
    expect(extractCvss('no score')).toBeNull();
  });
  it('derives a title', () => {
    expect(deriveTitle('CVE-2011-2523 (backdoored vsftpd 2.3.4 build) affects vsftpd 2.3.4 on APP-LEGACY-01:21'))
      .toBe('CVE-2011-2523 (backdoored vsftpd 2.3.4 build)');
  });
});
