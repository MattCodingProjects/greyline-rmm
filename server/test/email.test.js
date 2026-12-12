import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Nodemailer stub — injected into require.cache before each email.js load so
// that the CJS require('nodemailer') inside email.js picks up the fake.
// ---------------------------------------------------------------------------
const _sendMail = vi.fn(() => Promise.resolve({ messageId: 'x' }));
const _nodemailerStub = {
  createTransport: () => ({ sendMail: _sendMail }),
};

function _injectNodemailerStub() {
  const nmKey = require.resolve('nodemailer');
  require.cache[nmKey] = {
    id: nmKey,
    filename: nmKey,
    loaded: true,
    exports: _nodemailerStub,
    // minimal Module fields
    parent: null,
    children: [],
    paths: [],
  };
}

let email;

beforeEach(() => {
  process.env.DB_KEY = 'test';
  _injectNodemailerStub();
  delete require.cache[require.resolve('../email.js')];
  email = require('../email.js');
});

afterEach(() => {
  delete process.env.SECURITY_ALERT_EMAIL;
  delete process.env.SMTP_FROM;
  delete process.env.SMTP_USER;
});

describe('email._resolveSecurityRecipient', () => {
  it('prefers SECURITY_ALERT_EMAIL', () => {
    process.env.SECURITY_ALERT_EMAIL = 'sec@x.com';
    process.env.SMTP_FROM = 'from@x.com';
    expect(email._resolveSecurityRecipient()).toBe('sec@x.com');
  });

  it('falls back to SMTP_FROM when SECURITY_ALERT_EMAIL unset', () => {
    process.env.SMTP_FROM = 'from@x.com';
    expect(email._resolveSecurityRecipient()).toBe('from@x.com');
  });

  it('returns null when neither is set', () => {
    expect(email._resolveSecurityRecipient()).toBeNull();
  });

  it('falls back to SMTP_USER when SECURITY_ALERT_EMAIL and SMTP_FROM are unset', () => {
    process.env.SMTP_USER = 'user@x.com';
    expect(email._resolveSecurityRecipient()).toBe('user@x.com');
  });
});

describe('email.sendSecurityAlert', () => {
  it('no-ops (resolves) when SMTP is not configured', async () => {
    // No SMTP_HOST/USER/PASS in env → _getTransporter returns null → silent resolve.
    await expect(email.sendSecurityAlert({ subject: 's', text: 't' })).resolves.toBeUndefined();
  });
});

describe('email.sendSecurityAlert (configured transport)', () => {
  beforeEach(() => {
    _sendMail.mockClear();
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_USER = 'user@x.com';
    process.env.SMTP_PASS = 'pw';
    process.env.SECURITY_ALERT_EMAIL = 'sec@x.com';
    delete require.cache[require.resolve('../email.js')];
    email = require('../email.js');
  });
  afterEach(() => {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PASS;
  });

  it('sends with the correct envelope', async () => {
    await email.sendSecurityAlert({ subject: 'subj', text: 'body' });
    expect(_sendMail).toHaveBeenCalledTimes(1);
    const envelope = _sendMail.mock.calls[0][0];
    expect(envelope.to).toBe('sec@x.com');
    expect(envelope.subject).toBe('subj');
    expect(envelope.text).toBe('body');
    expect(envelope.from).toBeTruthy();
  });
});
