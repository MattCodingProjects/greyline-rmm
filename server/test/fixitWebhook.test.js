import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const SECRET = 'webhook-test-secret';
const URL = 'http://sidecar.test/alert';

function _alert() {
  return {
    id: 42,
    type: 'high_cpu',
    severity: 'high',
    title: 'CPU spike',
    message: 'outlook.exe 92%',
    timestamp: 1779000000000,
  };
}
function _client() {
  return { id: 'c-acme-laptop-1', name: 'Acme Laptop', companyId: 1 };
}

let fixitWebhook;
const origFetch = global.fetch;

beforeEach(() => {
  process.env.FIXIT_WEBHOOK_URL = URL;
  process.env.FIXIT_WEBHOOK_SECRET = SECRET;
  delete require.cache[require.resolve('../fixitWebhook.js')];
  fixitWebhook = require('../fixitWebhook.js');
});

afterEach(() => {
  global.fetch = origFetch;
  vi.restoreAllMocks();
});

describe('fireAlertWebhook', () => {
  it('posts the expected JSON body and HMAC header', async () => {
    let captured = null;
    global.fetch = vi.fn(async (url, init) => {
      captured = { url, init };
      return new Response('ok', { status: 200 });
    });

    await fixitWebhook.fireAlertWebhook(_alert(), _client());

    expect(captured.url).toBe(URL);
    expect(captured.init.method).toBe('POST');
    expect(captured.init.headers['content-type']).toMatch(/application\/json/i);
    expect(captured.init.headers['x-greyline-signature']).toMatch(/^sha256=[a-f0-9]{64}$/);
    expect(captured.init.headers['x-greyline-timestamp']).toMatch(/^\d{10}$/);
    expect(captured.init.headers['x-greyline-nonce']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    const body = JSON.parse(captured.init.body);
    expect(body.alertId).toBe(42);
    expect(body.clientId).toBe('c-acme-laptop-1');
    expect(body.severity).toBe('high');
    expect(body.kind).toBe('high_cpu');
    expect(body.title).toBe('CPU spike');
    expect(body.description).toBe('outlook.exe 92%');
    expect(body.ts).toBe(new Date(1779000000000).toISOString());
  });

  it('signs the body correctly so greyline-fixit would accept it', async () => {
    const crypto = require('node:crypto');
    let captured = null;
    global.fetch = vi.fn(async (_url, init) => {
      captured = init;
      return new Response('ok', { status: 200 });
    });

    await fixitWebhook.fireAlertWebhook(_alert(), _client());

    const expected = 'sha256=' + crypto
      .createHmac('sha256', SECRET)
      .update(`${captured.headers['x-greyline-timestamp']}.${captured.headers['x-greyline-nonce']}.`)
      .update(captured.body)
      .digest('hex');
    expect(captured.headers['x-greyline-signature']).toBe(expected);
  });

  it('no-ops silently when FIXIT_WEBHOOK_URL is missing', async () => {
    delete process.env.FIXIT_WEBHOOK_URL;
    delete require.cache[require.resolve('../fixitWebhook.js')];
    fixitWebhook = require('../fixitWebhook.js');

    const fetchSpy = vi.fn();
    global.fetch = fetchSpy;
    await fixitWebhook.fireAlertWebhook(_alert(), _client());
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('no-ops silently when FIXIT_WEBHOOK_SECRET is missing', async () => {
    delete process.env.FIXIT_WEBHOOK_SECRET;
    delete require.cache[require.resolve('../fixitWebhook.js')];
    fixitWebhook = require('../fixitWebhook.js');

    const fetchSpy = vi.fn();
    global.fetch = fetchSpy;
    await fixitWebhook.fireAlertWebhook(_alert(), _client());
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('retries up to 3 attempts on 500', async () => {
    let calls = 0;
    global.fetch = vi.fn(async () => {
      calls += 1;
      return new Response('boom', { status: 500 });
    });

    // Make backoff fast for tests
    process.env.FIXIT_WEBHOOK_RETRY_BASE_MS = '1';
    delete require.cache[require.resolve('../fixitWebhook.js')];
    fixitWebhook = require('../fixitWebhook.js');

    await fixitWebhook.fireAlertWebhook(_alert(), _client());
    expect(calls).toBe(3);
  });

  it('does NOT retry on 4xx', async () => {
    let calls = 0;
    global.fetch = vi.fn(async () => {
      calls += 1;
      return new Response('bad', { status: 400 });
    });

    process.env.FIXIT_WEBHOOK_RETRY_BASE_MS = '1';
    delete require.cache[require.resolve('../fixitWebhook.js')];
    fixitWebhook = require('../fixitWebhook.js');

    await fixitWebhook.fireAlertWebhook(_alert(), _client());
    expect(calls).toBe(1);
  });

  it('returns success on first 200', async () => {
    let calls = 0;
    global.fetch = vi.fn(async () => {
      calls += 1;
      return new Response('ok', { status: 200 });
    });

    await fixitWebhook.fireAlertWebhook(_alert(), _client());
    expect(calls).toBe(1);
  });

  it('truncates title to 100 chars when alert has none', async () => {
    let captured = null;
    global.fetch = vi.fn(async (_url, init) => {
      captured = JSON.parse(init.body);
      return new Response('ok', { status: 200 });
    });
    const longMsg = 'x'.repeat(200);
    await fixitWebhook.fireAlertWebhook(
      { ..._alert(), title: undefined, message: longMsg },
      _client(),
    );
    expect(captured.title.length).toBe(100);
    expect(captured.description).toBe(longMsg);
  });
});
