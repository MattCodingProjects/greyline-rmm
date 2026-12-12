import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { formatProvisionOutput, parseArgs } = require('../../scripts/provision-orchestrator-token.js');

describe('formatProvisionOutput', () => {
  it('includes the token once and both paste-ready entries when a tenant exists', () => {
    const out = formatProvisionOutput({ companyId: 'co-1', companyName: 'Acme', psrTenantId: 't-x', token: 'TOK123' });
    expect(out).toContain('TOK123');
    expect(out).toContain('"t-x": "TOK123"');   // chatbot entry (tenantId-keyed)
    expect(out).toContain('"co-1": "TOK123"');  // PSR entry (companyId-keyed)
    expect(out).not.toMatch(/No PSR tenant/);
  });

  it('warns and omits the chatbot entry when there is no tenant', () => {
    const out = formatProvisionOutput({ companyId: 'co-1', companyName: 'Acme', psrTenantId: null, token: 'TOK123' });
    expect(out).toMatch(/No PSR tenant/);
    expect(out).not.toContain('Chatbot .env ORCHESTRATOR_TOKENS entry'); // no chatbot section when no tenant
    expect(out).toContain('"co-1": "TOK123"'); // PSR entry still present
  });
});

describe('parseArgs', () => {
  it('parses a companyId target with flags', () => {
    const a = parseArgs(['node', 'x', 'co-42', '--label', 'HQ', '--url', 'http://h:1', '--json']);
    expect(a).toMatchObject({ target: 'co-42', label: 'HQ', url: 'http://h:1', json: true });
  });
  it('parses --all-missing', () => {
    expect(parseArgs(['node', 'x', '--all-missing']).target).toBe('--all-missing');
  });
});
