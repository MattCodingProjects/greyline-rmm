import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let app;
let db;
let cookie;

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-bot-proxy-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-bot-proxy';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.ORCHESTRATOR_TOKEN = 'test-orch-token';
  // Keep the suite hermetic: the default-fallback assertions below expect the
  // monitor to present ORCHESTRATOR_TOKEN, which only holds when no dedicated
  // CHATBOT_ADMIN_TOKEN is present in the ambient shell.
  delete process.env.CHATBOT_ADMIN_TOKEN;
  process.env.NODE_ENV = 'test';

  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: 'bp@x.com', passwordHash: await hashPassword('correct-horse-bot'), role: 'admin' });

  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));

  const login = await request(app).post('/api/auth/login').send({ email: 'bp@x.com', password: 'correct-horse-bot' });
  cookie = login.headers['set-cookie'][0];
});

describe('/api/bot/* proxy', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ uptime: 100 }),
    })));
  });

  it('rejects requests with no auth (401)', async () => {
    const res = await request(app).get('/api/bot/health');
    expect(res.status).toBe(401);
  });

  it('rejects orchestrator-bearer (session-only endpoint)', async () => {
    const res = await request(app)
      .get('/api/bot/health')
      .set('Authorization', `Bearer ${process.env.ORCHESTRATOR_TOKEN}`);
    expect(res.status).toBe(401);
  });

  it('accepts session cookie and forwards GET to chatbot', async () => {
    const res = await request(app).get('/api/bot/health').set('Cookie', cookie);
    expect(res.status).toBe(200);
    const fetchCall = global.fetch.mock.calls[0];
    expect(fetchCall[0]).toContain('/admin/health');
    expect(fetchCall[1].headers.Authorization).toBe(`Bearer ${process.env.ORCHESTRATOR_TOKEN}`);
  });

  // Wave 4 follow-up: the monitor presents a DEDICATED CHATBOT_ADMIN_TOKEN to the
  // chatbot's admin API when one is set, falling back to ORCHESTRATOR_TOKEN. This
  // mirrors the chatbot's own requireBearer fallback, so it stays fully transparent
  // until CHATBOT_ADMIN_TOKEN is set on both sides — at which point the chatbot admin
  // surface no longer shares a secret with the /api/actions orchestrator path.
  it('prefers CHATBOT_ADMIN_TOKEN over ORCHESTRATOR_TOKEN when set', async () => {
    const prev = process.env.CHATBOT_ADMIN_TOKEN;
    process.env.CHATBOT_ADMIN_TOKEN = 'dedicated-bot-admin-token';
    try {
      const res = await request(app).get('/api/bot/health').set('Cookie', cookie);
      expect(res.status).toBe(200);
      const fetchCall = global.fetch.mock.calls[0];
      expect(fetchCall[1].headers.Authorization).toBe('Bearer dedicated-bot-admin-token');
    } finally {
      if (prev === undefined) delete process.env.CHATBOT_ADMIN_TOKEN;
      else process.env.CHATBOT_ADMIN_TOKEN = prev;
    }
  });

  it('falls back to ORCHESTRATOR_TOKEN when CHATBOT_ADMIN_TOKEN is unset', async () => {
    const prev = process.env.CHATBOT_ADMIN_TOKEN;
    delete process.env.CHATBOT_ADMIN_TOKEN;
    try {
      const res = await request(app).get('/api/bot/health').set('Cookie', cookie);
      expect(res.status).toBe(200);
      const fetchCall = global.fetch.mock.calls[0];
      expect(fetchCall[1].headers.Authorization).toBe(`Bearer ${process.env.ORCHESTRATOR_TOKEN}`);
    } finally {
      if (prev !== undefined) process.env.CHATBOT_ADMIN_TOKEN = prev;
    }
  });

  it('forwards POST body to chatbot', async () => {
    const res = await request(app)
      .post('/api/bot/send-test')
      .set('Cookie', cookie)
      .send({ to: '+27821234567', text: 'hi' });
    expect(res.status).toBe(200);
    const fetchCall = global.fetch.mock.calls[0];
    expect(fetchCall[0]).toContain('/admin/send-test');
    expect(fetchCall[1].method).toBe('POST');
    expect(JSON.parse(fetchCall[1].body)).toEqual({ to: '+27821234567', text: 'hi' });
  });

  it('returns 502 when chatbot is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    const res = await request(app).get('/api/bot/health').set('Cookie', cookie);
    expect(res.status).toBe(502);
  });

  it('passes through chatbot status code (e.g. 404)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false, status: 404,
      text: async () => JSON.stringify({ error: 'unknown identity' }),
    })));
    const res = await request(app)
      .get('/api/bot/conversations/' + encodeURIComponent('+27000000000'))
      .set('Cookie', cookie);
    expect(res.status).toBe(404);
  });

  // A 401/403 from the chatbot means the MONITOR's orchestrator bearer was
  // rejected — a gateway/config problem, NOT the operator's session expiring.
  // Forwarding it as-is makes the dashboard (which treats any 401 as session
  // loss) bounce the operator to login. Remap upstream auth failures to 502.
  it('maps an upstream 401 to 502 (never forwards a chatbot-auth 401 to the dashboard)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false, status: 401,
      text: async () => JSON.stringify({ error: 'unauthenticated' }),
    })));
    const res = await request(app).get('/api/bot/health').set('Cookie', cookie);
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/bot backend|auth/i);
  });

  it('maps an upstream 403 to 502', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false, status: 403,
      text: async () => JSON.stringify({ error: 'forbidden' }),
    })));
    const res = await request(app).get('/api/bot/health').set('Cookie', cookie);
    expect(res.status).toBe(502);
  });
});
