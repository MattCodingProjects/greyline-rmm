// server/test/m365-export-convert.test.js
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parseCsv, convertExport, REQUIRED_COLUMNS } = require('../scripts/m365ExportConvert.js');

const HEADER = 'Timestamp,NetworkMessageId,ThreatTypes,DeliveryAction,SenderFromAddress,RecipientEmailAddress,Subject';
const ROW = '2026-07-26T10:30:00Z,msg-0001,Malware,Blocked,attacker@bad.example,user@tenant.example,Invoice';

describe('parseCsv', () => {
  it('parses a plain export into row objects keyed by header', () => {
    const rows = parseCsv(`${HEADER}\n${ROW}`);
    expect(rows).toHaveLength(1);
    expect(rows[0].NetworkMessageId).toBe('msg-0001');
    expect(rows[0].Subject).toBe('Invoice');
  });
  it('handles quoted fields containing commas, escaped quotes and newlines', () => {
    // Defender subjects routinely carry commas; Excel-style exports escape a
    // literal quote by doubling it, and a subject can contain a newline.
    const csv = `${HEADER}\n2026-07-26T10:30:00Z,msg-2,Phish,Delivered,a@b.example,c@d.example,"Urgent, please ""verify""\nyour account"`;
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0].Subject).toBe('Urgent, please "verify"\nyour account');
    expect(rows[0].DeliveryAction).toBe('Delivered');
  });
  it('tolerates CRLF line endings and a UTF-8 BOM', () => {
    // The portal's CSV download is CRLF and BOM-prefixed; without handling both,
    // the first column name becomes "﻿Timestamp" and every row loses it.
    const rows = parseCsv(`﻿${HEADER}\r\n${ROW}\r\n`);
    expect(rows).toHaveLength(1);
    expect(rows[0].Timestamp).toBe('2026-07-26T10:30:00Z');
  });
  it('ignores trailing blank lines', () => {
    expect(parseCsv(`${HEADER}\n${ROW}\n\n`)).toHaveLength(1);
  });
});

describe('convertExport', () => {
  it('converts a CSV export to an ingest payload carrying only the seven mapped fields', () => {
    const { payloads, stats } = convertExport(`${HEADER}\n${ROW}`);
    expect(payloads).toHaveLength(1);
    expect(payloads[0].provider).toBe('m365');
    expect(payloads[0].events).toHaveLength(1);
    expect(Object.keys(payloads[0].events[0]).sort()).toEqual([...REQUIRED_COLUMNS].sort());
    expect(stats).toMatchObject({ rowsRead: 1, converted: 1, cleanDropped: 0, chunks: 1 });
  });
  it('drops clean mail (no ThreatTypes) and reports the count rather than shrinking silently', () => {
    const clean = '2026-07-26T10:31:00Z,msg-0002,,Delivered,news@list.example,user@tenant.example,Newsletter';
    const { payloads, stats } = convertExport(`${HEADER}\n${ROW}\n${clean}`);
    expect(payloads[0].events).toHaveLength(1);
    expect(stats.rowsRead).toBe(2);
    expect(stats.cleanDropped).toBe(1);
    expect(stats.converted).toBe(1);
  });
  it('carries no columns beyond the seven, even when the export has extras', () => {
    // A raw EmailEvents export has ~40 columns of mailbox metadata. Carrying
    // only what the mapper reads keeps the payload minimal by construction.
    const wide = `${HEADER},SenderIPv4,AuthenticationDetails\n${ROW},203.0.113.9,"spf=pass"`;
    const { payloads } = convertExport(wide);
    expect(payloads[0].events[0]).not.toHaveProperty('SenderIPv4');
    expect(payloads[0].events[0]).not.toHaveProperty('AuthenticationDetails');
  });
  it('accepts a JSON array export', () => {
    const json = JSON.stringify([{ Timestamp: '2026-07-26T10:30:00Z', NetworkMessageId: 'msg-j1', ThreatTypes: 'Phish', DeliveryAction: 'Delivered', SenderFromAddress: 'a@b.example', RecipientEmailAddress: 'c@d.example', Subject: 'Hi' }]);
    const { payloads, stats } = convertExport(json);
    expect(stats.converted).toBe(1);
    expect(payloads[0].events[0].NetworkMessageId).toBe('msg-j1');
  });
  it('accepts the API result wrapper shapes ({Results:[...]} and {value:[...]})', () => {
    const row = { Timestamp: '2026-07-26T10:30:00Z', NetworkMessageId: 'msg-w1', ThreatTypes: 'Spam', DeliveryAction: 'Junked', SenderFromAddress: 'a@b.example', RecipientEmailAddress: 'c@d.example', Subject: 'Deal' };
    expect(convertExport(JSON.stringify({ Results: [row] })).stats.converted).toBe(1);
    expect(convertExport(JSON.stringify({ value: [row] })).stats.converted).toBe(1);
  });
  it('throws naming every missing required column', () => {
    const short = 'Timestamp,NetworkMessageId,ThreatTypes\n2026-07-26T10:30:00Z,msg-3,Phish';
    expect(() => convertExport(short)).toThrow(/DeliveryAction/);
    expect(() => convertExport(short)).toThrow(/SenderFromAddress/);
    expect(() => convertExport(short)).toThrow(/Subject/);
  });
  it('throws on an empty or header-only export rather than emitting an empty payload', () => {
    expect(() => convertExport('')).toThrow(/empty/i);
    expect(() => convertExport(HEADER)).toThrow(/no rows/i);
  });
  it('chunks at the ingest cap so a large export cannot be rejected as too many events', () => {
    const rows = Array.from({ length: 2500 }, (_, i) =>
      `2026-07-26T10:30:00Z,msg-${i},Phish,Delivered,a@b.example,c@d.example,Subject ${i}`).join('\n');
    const { payloads, stats } = convertExport(`${HEADER}\n${rows}`);
    expect(stats.converted).toBe(2500);
    expect(payloads).toHaveLength(2);
    expect(payloads[0].events).toHaveLength(2000); // schema.js MAX_EVENTS
    expect(payloads[1].events).toHaveLength(500);
    expect(payloads.every((p) => p.provider === 'm365')).toBe(true);
  });
});

describe('round-trip through the real m365 mapper', () => {
  it('produces rows the shipped mapper maps to the expected severities and actions', () => {
    // The point of the converter is that its output is ingestible as-is, so
    // assert against the REAL mapper rather than a restatement of its rules.
    const { mapM365Events } = require('../security/email/providers/m365.js');
    const csv = [
      HEADER,
      '2026-07-26T10:30:00Z,m-1,Malware,Blocked,a@b.example,u@t.example,Invoice',
      '2026-07-26T10:31:00Z,m-2,Phish,Delivered,a@b.example,u@t.example,Verify now',
      '2026-07-26T10:32:00Z,m-3,"Phish, Spam",Junked,a@b.example,u@t.example,Deal',
      '2026-07-26T10:33:00Z,m-4,,Delivered,news@l.example,u@t.example,Newsletter',
    ].join('\n');
    const { payloads } = convertExport(csv);
    const mapped = mapM365Events(payloads[0]);
    expect(mapped).toHaveLength(3); // clean mail already dropped by the converter
    expect(mapped[0]).toMatchObject({ externalId: 'm-1', type: 'malware', action: 'blocked', severity: 'CRITICAL' });
    expect(mapped[1]).toMatchObject({ externalId: 'm-2', type: 'phishing', action: 'delivered', severity: 'CRITICAL' });
    // Combined "Phish, Spam" must resolve to phishing, and Junked to quarantined.
    expect(mapped[2]).toMatchObject({ externalId: 'm-3', type: 'phishing', action: 'quarantined', severity: 'WARNING' });
    expect(mapped[0].detectedAt).toBe(Date.parse('2026-07-26T10:30:00Z'));
  });
});
