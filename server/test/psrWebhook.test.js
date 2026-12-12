import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const SIGNAL = {
  severity: 'CRITICAL', kind: 'service_down', service: 'spooler',
  title: "Service 'spooler' down on PC-1", detail: 'not running',
  status: 'firing', timestamp: 1749600000000,
};
const CLIENT = { id: 'c-1', name: 'PC-1', companyId: 'co-1' };

let psrWebhook;
const origFetch = global.fetch;

beforeEach(() => {
  process.env.PSR_BASE_URL = 'http://psr.test:8000';
  process.env.PSR_API_KEY = 'k-test';
  process.env.PSR_WEBHOOK_RETRY_BASE_MS = '1';
  // Fresh module each test so _missingConfigWarned resets
  delete require.cache[require.resolve('../psrWebhook.js')];
  psrWebhook = require('../psrWebhook.js');
});

afterEach(() => {
  delete process.env.PSR_BASE_URL;
  delete process.env.PSR_API_KEY;
  delete process.env.PSR_WEBHOOK_RETRY_BASE_MS;
  delete process.env.PSR_WEBHOOK_TIMEOUT_MS;
  global.fetch = origFetch;
  vi.restoreAllMocks();
});

describe('fireServerSignalWebhook', () => {
  it('POSTs the signal to /alerts/ingest/greyline with X-API-Key', async () => {
    let captured = null;
    global.fetch = vi.fn(async (url, init) => {
      captured = { url, init };
      return new Response('ok', { status: 200 });
    });

    await psrWebhook.fireServerSignalWebhook(SIGNAL, CLIENT);

    expect(captured.url).toBe('http://psr.test:8000/alerts/ingest/greyline');
    expect(captured.init.method).toBe('POST');
    expect(captured.init.headers['x-api-key']).toBe('k-test');
    const body = JSON.parse(captured.init.body);
    expect(body).toMatchObject({
      clientId: 'c-1', deviceName: 'PC-1', companyId: 'co-1',
      severity: 'CRITICAL', kind: 'service_down', service: 'spooler',
      title: "Service 'spooler' down on PC-1", description: 'not running',
      status: 'firing',
    });
    expect(body.ts).toBe(new Date(1749600000000).toISOString());
  });

  it('no-ops silently when PSR env is unset', async () => {
    delete process.env.PSR_BASE_URL;
    // Re-require so the module sees the missing env at init time (for the warn-once flag)
    delete require.cache[require.resolve('../psrWebhook.js')];
    psrWebhook = require('../psrWebhook.js');

    const fetchSpy = vi.fn();
    global.fetch = fetchSpy;
    await psrWebhook.fireServerSignalWebhook(SIGNAL, CLIENT);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('retries on 5xx up to 3 attempts', async () => {
    global.fetch = vi.fn(async () => new Response('boom', { status: 502 }));

    await psrWebhook.fireServerSignalWebhook(SIGNAL, CLIENT);
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it('does not retry on 4xx', async () => {
    global.fetch = vi.fn(async () => new Response('bad', { status: 422 }));

    await psrWebhook.fireServerSignalWebhook(SIGNAL, CLIENT);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('never throws on network error', async () => {
    global.fetch = vi.fn(async () => { throw new Error('ECONNREFUSED'); });

    await expect(psrWebhook.fireServerSignalWebhook(SIGNAL, CLIENT)).resolves.toBeUndefined();
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it('strips a trailing slash from PSR_BASE_URL', async () => {
    process.env.PSR_BASE_URL = 'http://psr.test:8000/';
    delete require.cache[require.resolve('../psrWebhook.js')];
    psrWebhook = require('../psrWebhook.js');

    let capturedUrl = null;
    global.fetch = vi.fn(async (url) => {
      capturedUrl = url;
      return new Response('ok', { status: 200 });
    });

    await psrWebhook.fireServerSignalWebhook(SIGNAL, CLIENT);
    expect(capturedUrl).toBe('http://psr.test:8000/alerts/ingest/greyline');
  });

  it('aborts a hung request after the timeout and retries', async () => {
    process.env.PSR_WEBHOOK_TIMEOUT_MS = '5';
    global.fetch = vi.fn((url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));

    await psrWebhook.fireServerSignalWebhook(SIGNAL, CLIENT);
    expect(global.fetch).toHaveBeenCalledTimes(3);   // each attempt times out + retries
  });

  it('null service and missing client fields serialize safely', async () => {
    let capturedBody = null;
    global.fetch = vi.fn(async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return new Response('ok', { status: 200 });
    });

    await psrWebhook.fireServerSignalWebhook(
      { ...SIGNAL, service: undefined, detail: undefined },
      undefined,
    );

    expect(capturedBody.service).toBeNull();
    expect(capturedBody.description).toBe('');
    expect(capturedBody.clientId).toBeNull();
    expect(capturedBody.deviceName).toBe('');
    expect(capturedBody.companyId).toBe('');
  });
});
