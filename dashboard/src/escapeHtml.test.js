import { describe, it, expect } from 'vitest';
import { escapeHtml } from './escapeHtml.js';

describe('escapeHtml', () => {
  it('escapes the five XML/HTML entities', () => {
    expect(escapeHtml('<img src=x onerror=alert(1)>'))
      .toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(escapeHtml('"quoted" & \'single\''))
      .toBe('&quot;quoted&quot; &amp; &#39;single&#39;');
  });

  it('passes through safe input unchanged', () => {
    expect(escapeHtml('regular text 123')).toBe('regular text 123');
  });

  it('handles non-string input safely', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
    expect(escapeHtml(42)).toBe('42');
  });
});
