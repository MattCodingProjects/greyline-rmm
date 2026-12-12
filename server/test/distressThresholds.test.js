import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
beforeEach(() => {
  process.env.NODE_ENV = 'test';
  // Isolate the DB file, or db.js falls back to the real server/greyline.json and
  // any save() clobbers it (see routePolicy.test.js fix, 2026-07-01).
  process.env.DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-distress-thresh-')), 'greyline.json');
  process.env.DB_KEY = 'test-key-distress-thresh';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  db._resetForTests();
});

describe('distress thresholds', () => {
  it('getMergedThresholds includes distress defaults', () => {
    const t = db.getMergedThresholds('no-such-company');
    expect(t).toMatchObject({
      distressLoadRatio: 2.0,
      distressCpuFallbackPercent: 90,
      distressRamPercent: 90,
      distressSwapPercent: 25,
      distressSustainMinutes: 5,
    });
  });
});
