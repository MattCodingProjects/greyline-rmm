const nodemailer = require('nodemailer');
const db = require('./db');

const COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes
const _cooldowns = {}; // { "companyId:alertType:deviceId": timestamp }

let _transporter = null;

function _getTransporter() {
  if (_transporter) return _transporter;
  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || '587', 10);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) return null;
  _transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
  return _transporter;
}

function _isOnCooldown(key) {
  const last = _cooldowns[key];
  if (!last) return false;
  return (Date.now() - last) < COOLDOWN_MS;
}

/**
 * Send email notification for a new alert if the company has notifications enabled.
 */
function notifyIfNeeded(alert, client, opts = {}) {
  if (!client || !client.companyId) return;

  const company = db.getCompany(client.companyId);
  if (!company) return;
  if (!company.notifyEnabled) return;
  if (!company.notifySeverities.includes(alert.severity)) return;
  if (!company.notifyEmails || company.notifyEmails.length === 0) return;

  const cooldownKey = `${client.companyId}:${alert.type}:${client.id}`;
  // event-class alerts notify on every distinct occurrence (row inserts are
  // already capped per day by the dispatch path), so they may bypass the
  // 30-min anti-spam cooldown; reminders arrive 24h apart and never hit it.
  if (!opts.bypassCooldown && _isOnCooldown(cooldownKey)) return;

  const transporter = _getTransporter();
  if (!transporter) return;

  const prefix = opts.reminder ? '[REMINDER] ' : '';
  const subject = `${prefix}[${alert.severity}] ${alert.type} — ${client.name} (${company.name})`;
  const text = [
    `Device:    ${client.name}`,
    `Company:   ${company.name}`,
    `Severity:  ${alert.severity}`,
    `Alert:     ${alert.type}`,
    `Detail:    ${alert.detail || '—'}`,
    `Time:      ${new Date(alert.timestamp).toISOString()}`,
    '',
    '—',
    'Greyline Monitor',
  ].join('\n');

  const from = process.env.SMTP_FROM || process.env.SMTP_USER;

  transporter.sendMail({
    from,
    to: company.notifyEmails.join(', '),
    subject,
    text,
  }).then(() => {
    _cooldowns[cooldownKey] = Date.now();
    console.log(`[EMAIL] Sent: ${subject}`);
  }).catch(err => {
    console.error(`[EMAIL] Failed: ${err.message}`);
  });
}

// test seam: inject a fake transporter (bypasses SMTP env requirements)
function _setTransporterForTest(t) { _transporter = t; }

/**
 * Resolve the recipient for security alerts: SECURITY_ALERT_EMAIL (comma-separated),
 * else SMTP_FROM, else SMTP_USER, else null.
 */
function _resolveSecurityRecipient() {
  const explicit = (process.env.SECURITY_ALERT_EMAIL || '').trim();
  if (explicit) return explicit;
  const from = (process.env.SMTP_FROM || process.env.SMTP_USER || '').trim();
  return from || null;
}

/**
 * Send a security alert email. Fire-and-forget; resolves to undefined on no-op
 * (no transport / no recipient) and never rejects.
 */
function sendSecurityAlert({ subject, text }) {
  const transporter = _getTransporter();
  if (!transporter) return Promise.resolve();
  const to = _resolveSecurityRecipient();
  if (!to) return Promise.resolve();
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  return transporter.sendMail({ from, to, subject, text })
    .then(() => { console.log(`[security-alert] sent: ${subject}`); })
    .catch(err => { console.error(`[security-alert] failed: ${err.message}`); });
}

/**
 * Generic single send on the shared transport. Never rejects; resolves false
 * on no-transport / no-recipient / failure. Used by the SOC incident notifier.
 */
function sendMail({ to, subject, text }) {
  const transporter = _getTransporter();
  if (!transporter || !to) return Promise.resolve(false);
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  return transporter.sendMail({ from, to, subject, text })
    .then(() => { console.log(`[EMAIL] Sent: ${subject}`); return true; })
    .catch((err) => { console.error(`[EMAIL] Failed: ${err.message}`); return false; });
}

module.exports = { notifyIfNeeded, sendSecurityAlert, sendMail, _resolveSecurityRecipient, _setTransporterForTest };
