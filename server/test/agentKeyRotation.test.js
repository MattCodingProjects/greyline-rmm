import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import request from 'supertest';
const require = createRequire(import.meta.url);

// AGENT_KEY dual-key rollover: to rotate the shared bootstrap key without a hard
// fleet cutover, the monitor accepts BOTH the current AGENT_KEY and an optional
// AGENT_KEY_NEXT during the rotation window. Operators set AGENT_KEY_NEXT, rebuild
// + redistribute agent exes carrying the new key at their own pace (old agents keep
// working on AGENT_KEY the whole time), then promote NEXT to AGENT_KEY and drop old.
let app, db, psrClient;

function build() {
  const express = require('express');
  const a = express();
  a.use(express.json());
  a.use('/api/agents', require('../routes/agents.js'));
  return a;
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-keyrot-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-keyrot';
  process.env.AGENT_KEY = 'current-key-AAAA';
  delete process.env.AGENT_KEY_NEXT;
  for (const m of ['../db.js', '../psrClient.js', '../routes/agents.js', '../auth.js']) {
    delete require.cache[require.resolve(m)];
  }
  psrClient = require('../psrClient.js');
  vi.spyOn(psrClient, 'registerIdentity').mockResolvedValue({ tenantId: 't-1', personId: 'p-1' });
  db = require('../db.js');
  app = build();
});
afterEach(() => { delete process.env.AGENT_KEY_NEXT; });

const onboardBody = (key, clientId) => ({
  bootstrapKey: key, company: 'Acme', personName: 'Jane', phone: '+27821234567',
  clientName: 'JANE-PC', os: 'win32', clientId,
});

describe('enroll — dual-key acceptance', () => {
  it('accepts the current AGENT_KEY', async () => {
    const res = await request(app).post('/api/agents/enroll').send({ clientId: 'd-1', legacyKey: 'current-key-AAAA' });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
  });

  it('rejects a wrong key (401) when no NEXT is configured', async () => {
    const res = await request(app).post('/api/agents/enroll').send({ clientId: 'd-1', legacyKey: 'next-key-BBBB' });
    expect(res.status).toBe(401);
  });

  it('accepts AGENT_KEY_NEXT once configured (rotation window)', async () => {
    process.env.AGENT_KEY_NEXT = 'next-key-BBBB';
    const withCur = await request(app).post('/api/agents/enroll').send({ clientId: 'd-1', legacyKey: 'current-key-AAAA' });
    const withNext = await request(app).post('/api/agents/enroll').send({ clientId: 'd-2', legacyKey: 'next-key-BBBB' });
    expect(withCur.status).toBe(200); // old agents keep working
    expect(withNext.status).toBe(200); // new agents work too
  });

  it('still rejects an unrelated key even during the rotation window', async () => {
    process.env.AGENT_KEY_NEXT = 'next-key-BBBB';
    const res = await request(app).post('/api/agents/enroll').send({ clientId: 'd-1', legacyKey: 'totally-wrong' });
    expect(res.status).toBe(401);
  });
});

describe('onboard — dual-key acceptance', () => {
  it('accepts the current AGENT_KEY (legacy path)', async () => {
    const res = await request(app).post('/api/agents/onboard').send(onboardBody('current-key-AAAA', 'd-1'));
    expect(res.status).toBe(200);
  });

  it('accepts AGENT_KEY_NEXT during rotation, rejects a wrong key', async () => {
    process.env.AGENT_KEY_NEXT = 'next-key-BBBB';
    const ok = await request(app).post('/api/agents/onboard').send(onboardBody('next-key-BBBB', 'd-1'));
    expect(ok.status).toBe(200);
    const bad = await request(app).post('/api/agents/onboard').send(onboardBody('nope', 'd-2'));
    expect(bad.status).toBe(401);
  });
});

describe('matchesAgentKey (pure helper)', () => {
  it('matches current or next, rejects others, ignores empty/undefined config', () => {
    delete require.cache[require.resolve('../auth.js')];
    process.env.AGENT_KEY = 'K1';
    process.env.AGENT_KEY_NEXT = 'K2';
    const { matchesAgentKey } = require('../auth.js');
    expect(matchesAgentKey('K1')).toBe(true);
    expect(matchesAgentKey('K2')).toBe(true);
    expect(matchesAgentKey('K3')).toBe(false);
    expect(matchesAgentKey('')).toBe(false);
    expect(matchesAgentKey(undefined)).toBe(false);
    // An empty AGENT_KEY_NEXT must not become a wildcard that accepts empty input.
    process.env.AGENT_KEY_NEXT = '';
    delete require.cache[require.resolve('../auth.js')];
    const auth2 = require('../auth.js');
    expect(auth2.matchesAgentKey('')).toBe(false);
    expect(auth2.matchesAgentKey('K1')).toBe(true);
  });
});
