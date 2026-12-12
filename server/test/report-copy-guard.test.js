import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');

// Copy that reaches a CLIENT-FACING branded document. House style: no em-dashes.
// Comments are exempt (they are not client-visible), so they are stripped first.
const SERVER_COPY_FILES = [
  'server/security/compliance/popiaReport.js',
  'server/security/training/defaults.js',
  'server/security/ir/defaults.js',
  'server/security/ir/reportData.js',
];

// The five printable client documents. Test files are deliberately excluded:
// their fixtures quote evidence, which legitimately contains em-dashes.
const DASHBOARD_COPY_FILES = [
  'dashboard/src/v2/routes/PopiaReport.tsx',
  'dashboard/src/v2/routes/SecurityScanReport.tsx',
  'dashboard/src/v2/routes/EmailSecurityDigest.tsx',
  'dashboard/src/v2/routes/PostIncidentReport.tsx',
  'dashboard/src/v2/routes/TrainingPackView.tsx',
  'dashboard/src/v2/routes/reportTheme.tsx',
];

const COPY_FILES = [...SERVER_COPY_FILES, ...DASHBOARD_COPY_FILES];

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n');
}

// Matches a literal em-dash as well as the HTML entity forms that render as one
// in a browser ('&mdash;', '&#8212;', '&#x2014;') -- an entity reaches the printed
// page exactly like the raw character, so it is just as much a house-style defect.
const EM_DASH_RE = /\u2014|\\u2014|&mdash;|&#0*8212;?|&#x0*2014;?/i;

describe('client-facing report copy is em-dash free', () => {
  it.each(COPY_FILES)('%s', (rel) => {
    const src = fs.readFileSync(path.join(REPO, rel), 'utf8');
    // Precondition: the line-comment strip above would truncate a '//' inside a
    // URL string, hiding real copy from this guard. None of these files has one.
    expect(src).not.toContain('://');
    const offending = stripComments(src)
      .split('\n')
      .map((line, i) => [i + 1, line])
      .filter(([, line]) => EM_DASH_RE.test(line));
    expect(offending).toEqual([]);
  });
});
