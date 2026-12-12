import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

describe('registeredApps data module', () => {
  const REGISTERED_APPS = require('../data/registeredApps.js');

  it('exports a non-empty array of {key,name}', () => {
    expect(Array.isArray(REGISTERED_APPS)).toBe(true);
    expect(REGISTERED_APPS.length).toBeGreaterThan(0);
    for (const app of REGISTERED_APPS) {
      expect(typeof app.key).toBe('string');
      expect(typeof app.name).toBe('string');
    }
  });

  it('every key matches the server APP_KEY rule ^[a-z0-9_-]{1,32}$', () => {
    for (const app of REGISTERED_APPS) {
      expect(app.key).toMatch(/^[a-z0-9_-]{1,32}$/);
    }
  });

  it('includes the known curated apps', () => {
    const keys = REGISTERED_APPS.map(a => a.key);
    expect(keys).toEqual(
      expect.arrayContaining(['chrome', 'firefox', 'edge', 'teams', 'outlook', 'slack', 'zoom', 'onedrive'])
    );
  });
});
