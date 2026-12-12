import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let app, db, totp;
const EMAIL = 'mfa@x.com';
const PW = 'correct-horse-mfa';

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-mfa-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-mfa';
  process.env.AGENT_KEY = 'test-agent-key';
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  totp = require('../totp.js');
  const { hashPassword } = require('../auth.js');
  db.createUser({ email: EMAIL, passwordHash: await hashPassword(PW), role: 'admin' });
  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));
});

async function login() {
  return request(app).post('/api/auth/login').send({ email: EMAIL, password: PW });
}

describe('operator MFA', () => {
  it('non-MFA user logs in exactly as before (opt-in safety)', async () => {
    const res = await login();
    expect(res.status).toBe(200);
    expect(res.body.mfaRequired).toBeFalsy();
    expect(res.headers['set-cookie']?.[0]).toContain('sid=');
  });

  it('full enroll → two-step login → backup code → disable flow', async () => {
    // log in (still non-MFA) to get an authed cookie for setup
    const cookie = (await login()).headers['set-cookie'][0];

    // setup → pending secret + otpauth url
    const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie);
    expect(setup.status).toBe(200);
    const secret = setup.body.secret;
    expect(setup.body.otpauthUrl).toContain('otpauth://totp/');

    // enable with a valid code
    const enable = await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie)
      .send({ code: totp.totp(secret) });
    expect(enable.status).toBe(200);
    expect(enable.body.backupCodes).toHaveLength(10);
    const backupCode = enable.body.backupCodes[0];

    // now login is two-step: password → mfaRequired
    const step1 = await login();
    expect(step1.status).toBe(200);
    expect(step1.body.mfaRequired).toBe(true);
    expect(step1.headers['set-cookie']).toBeUndefined(); // no session yet
    const mfaToken = step1.body.mfaToken;

    // wrong code rejected
    const bad = await request(app).post('/api/auth/login/mfa').send({ mfaToken, code: '000000' });
    expect(bad.status).toBe(401);

    // correct TOTP completes login (fresh challenge, since the token may have been consumed)
    const s1b = await login();
    const ok = await request(app).post('/api/auth/login/mfa')
      .send({ mfaToken: s1b.body.mfaToken, code: totp.totp(secret) });
    expect(ok.status).toBe(200);
    expect(ok.headers['set-cookie'][0]).toContain('sid=');
    const authedCookie = ok.headers['set-cookie'][0];

    // backup code works once
    const s2 = await login();
    const bu1 = await request(app).post('/api/auth/login/mfa')
      .send({ mfaToken: s2.body.mfaToken, code: backupCode });
    expect(bu1.status).toBe(200);

    // same backup code is now consumed → rejected
    const s3 = await login();
    const bu2 = await request(app).post('/api/auth/login/mfa')
      .send({ mfaToken: s3.body.mfaToken, code: backupCode });
    expect(bu2.status).toBe(401);

    // disable with a valid code → back to single-step. Reuse the session from the
    // earlier TOTP login: re-logging-in here would need a NEW code, since single-use
    // now blocks replaying the same code within its window. disable() uses the
    // stateless verifyTotp, so the same digits still authorize it.
    const disable = await request(app).post('/api/auth/mfa/disable').set('Cookie', authedCookie)
      .send({ code: totp.totp(secret) });
    expect(disable.status).toBe(200);

    const after = await login();
    expect(after.body.mfaRequired).toBeFalsy();
    expect(after.headers['set-cookie'][0]).toContain('sid=');
  });
});
