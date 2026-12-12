#!/usr/bin/env node
'use strict';
// Sends a single plaintext alert email using the monitor's existing SMTP creds.
// Reuses server/.env (SMTP_HOST/PORT/USER/PASS) so there is no second mail config.
// Inputs via env: MAIL_SUBJECT, MAIL_BODY, MAIL_TO. Exits non-zero on failure.
const path = require('path');
const SERVER_DIR = path.resolve(__dirname, '..', '..', 'server');
require(path.join(SERVER_DIR, 'node_modules', 'dotenv')).config({ path: path.join(SERVER_DIR, '.env') });
const nodemailer = require(path.join(SERVER_DIR, 'node_modules', 'nodemailer'));

const to = process.env.MAIL_TO;
const subject = process.env.MAIL_SUBJECT || 'Greyline backup alert';
const text = process.env.MAIL_BODY || '';
const host = process.env.SMTP_HOST;
const from = process.env.SMTP_FROM || process.env.SMTP_USER;

if (!host || !to) {
  console.error('[backup-mailer] SMTP_HOST or MAIL_TO missing — cannot send alert');
  process.exit(1);
}

const transporter = nodemailer.createTransport({
  host,
  port: parseInt(process.env.SMTP_PORT || '587', 10),
  secure: process.env.SMTP_SECURE === 'true',
  auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
});

transporter.sendMail({ from, to, subject, text })
  .then(() => { console.log('[backup-mailer] sent'); process.exit(0); })
  .catch((e) => { console.error('[backup-mailer] send failed:', e.message); process.exit(1); });
