import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';

const require = createRequire(import.meta.url);

let app;

beforeAll(() => {
  // MUST be set before require('../index.js') — onboardLimiter is built at module-load time
  process.env.ONBOARD_RATE_LIMIT = '2';

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-onboard-rl-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-onboard-rl';
  process.env.AGENT_KEY = 'boot-key-rl';
  process.env.NODE_ENV = 'test';

  // Clear cache so index.js is freshly evaluated with the new env vars
  for (const m of ['../db.js', '../index.js']) {
    try { delete require.cache[require.resolve(m)]; } catch (_) {}
  }

  ({ app } = require('../index.js'));
});

afterAll(() => {
  delete process.env.ONBOARD_RATE_LIMIT;
});

describe('POST /api/agents/onboard — per-IP rate limit', () => {
  it('passes the first two requests and returns 429 on the third', async () => {
    // Empty body is fine — the limiter runs before the handler, so handler status
    // (400 for missing fields) does not matter; only the limiter status on r3 matters.
    const r1 = await request(app).post('/api/agents/onboard').send({});
    expect(r1.status).not.toBe(429); // within limit

    const r2 = await request(app).post('/api/agents/onboard').send({});
    expect(r2.status).not.toBe(429); // within limit

    const r3 = await request(app).post('/api/agents/onboard').send({});
    expect(r3.status).toBe(429);     // rate limit exceeded
  });
});
