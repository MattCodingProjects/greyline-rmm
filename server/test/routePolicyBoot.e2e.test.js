import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let app, _collectRoutes;
beforeAll(() => {
  process.env.DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gr-boot-')), 'db.json');
  process.env.DB_KEY = 'test-db-key-boot'; process.env.AGENT_KEY = 'k'; process.env.NODE_ENV = 'test';
  for (const m of ['../db.js', '../index.js', '../middleware/routePolicy.js']) { try { delete require.cache[require.resolve(m)]; } catch {} }
  ({ _collectRoutes } = require('../middleware/routePolicy.js'));
  ({ app } = require('../index.js'));
});

it('boots (every route declares a policy)', () => {
  // If index.js reached here without process.exit, every route is policied.
  expect(app).toBeTruthy();
});

it('prints the current route inventory for reference', () => {
  const lines = _collectRoutes(app).map(r => `${r.method} ${r.path}`).sort();
  console.log('ROUTE_INVENTORY\n' + lines.join('\n'));
  expect(lines.length).toBeGreaterThan(0);
});

it('every route in the real app declares a policy (no allowlist)', () => {
  const { assertAllRoutesPolicied } = require('../middleware/routePolicy.js');
  expect(() => assertAllRoutesPolicied(app)).not.toThrow();
});
