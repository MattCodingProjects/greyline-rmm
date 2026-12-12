import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { stripEmDashes } = require('../security/reportText.js');

describe('stripEmDashes', () => {
  it('replaces a spaced em-dash with a comma', () => {
    expect(stripEmDashes('3 detected — 2 blocked')).toBe('3 detected, 2 blocked');
  });

  it('replaces an unspaced em-dash with a comma', () => {
    expect(stripEmDashes('word—word')).toBe('word, word');
  });

  it('replaces every occurrence in one string', () => {
    expect(stripEmDashes('a — b — c')).toBe('a, b, c');
  });

  it('returns a plain hyphen for a lone em-dash', () => {
    expect(stripEmDashes('—')).toBe('-');
    expect(stripEmDashes('  —  ')).toBe('-');
  });

  it('does not leave a doubled comma when text already had one', () => {
    expect(stripEmDashes('a, — b')).toBe('a, b');
  });

  it('does not leave a comma before sentence punctuation', () => {
    expect(stripEmDashes('the outcome was fine —.')).toBe('the outcome was fine.');
    expect(stripEmDashes('(see the note —)')).toBe('(see the note)');
  });

  it('does not leave a trailing comma at the end of the string', () => {
    expect(stripEmDashes('contained the incident —')).toBe('contained the incident');
  });

  it('leaves text without an em-dash byte-for-byte unchanged', () => {
    const evidence = 'Ransomware behavior detected on ws-1 (hyphen-joined, en–dash kept)';
    expect(stripEmDashes(evidence)).toBe(evidence);
  });

  it('passes non-strings through unchanged', () => {
    expect(stripEmDashes(null)).toBe(null);
    expect(stripEmDashes(undefined)).toBe(undefined);
    expect(stripEmDashes('')).toBe('');
  });

  it('does not leave a leading comma when the text opens with an em-dash', () => {
    expect(stripEmDashes('— started here')).toBe('started here');
    expect(stripEmDashes('—started here')).toBe('started here');
  });

  it('collapses consecutive em-dashes', () => {
    expect(stripEmDashes('a —— b')).toBe('a, b');
  });

  it('keeps a legitimate leading comma that the em-dash did not create', () => {
    expect(stripEmDashes(', hello — world')).toBe(', hello, world');
  });
});
