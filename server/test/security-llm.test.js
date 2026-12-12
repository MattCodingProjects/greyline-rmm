import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { makeCallLlm } = require('../security/llm.js');

describe('callLlm', () => {
  it('posts messages and returns the assistant content', async () => {
    let captured;
    const fakeFetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'hello' } }] }) };
    };
    const call = makeCallLlm({ fetchImpl: fakeFetch, baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' });
    const out = await call([{ role: 'user', content: 'hi' }]);
    expect(out).toBe('hello');
    expect(captured.url).toBe('https://x/v1/chat/completions');
    expect(JSON.parse(captured.opts.body).model).toBe('m');
    expect(captured.opts.headers.Authorization).toBe('Bearer k');
  });
  it('throws on non-2xx', async () => {
    const fakeFetch = async () => ({ ok: false, status: 500, text: async () => 'boom' });
    const call = makeCallLlm({ fetchImpl: fakeFetch, baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' });
    await expect(call([{ role: 'user', content: 'hi' }])).rejects.toThrow(/LLM request failed/);
  });
  it('throws when apiKey missing', async () => {
    const call = makeCallLlm({ fetchImpl: async () => ({}), baseUrl: 'https://x/v1', apiKey: '', model: 'm' });
    await expect(call([{ role: 'user', content: 'hi' }])).rejects.toThrow(/LLM_API_KEY/);
  });
});
