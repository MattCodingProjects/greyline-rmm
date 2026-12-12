import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const demo = require('../security/email/__fixtures__/m365-sample.json');
const { parseEmailPayload, EmailSchemaError } = require('../security/email/schema.js');
const { mapM365Events, isTriageCandidate } = require('../security/email/providers/m365.js');

describe('email M365 mapping', () => {
  it('parses a valid payload', () => {
    const p = parseEmailPayload(demo);
    expect(p.provider).toBe('m365');
    expect(p.events).toHaveLength(4);
  });
  it('rejects a payload with no events array', () => {
    expect(() => parseEmailPayload({ provider: 'm365' })).toThrow(EmailSchemaError);
  });
  it('maps Defender records to normalized events', () => {
    const events = mapM365Events(parseEmailPayload(demo));
    const phishDelivered = events.find((e) => e.externalId === 'a1b2c3d4-0003');
    expect(phishDelivered.type).toBe('phishing');
    expect(phishDelivered.action).toBe('delivered');
    expect(phishDelivered.severity).toBe('CRITICAL'); // delivered phish
    const malware = events.find((e) => e.externalId === 'a1b2c3d4-0002');
    expect(malware.type).toBe('malware');
    expect(malware.severity).toBe('CRITICAL');
    expect(malware.action).toBe('quarantined');
    const spam = events.find((e) => e.externalId === 'a1b2c3d4-0004');
    expect(spam.severity).toBe('INFO');
    expect(typeof spam.detectedAt).toBe('number');
  });
  it('flags delivered phish and malware as triage candidates, routine spam not', () => {
    const events = mapM365Events(parseEmailPayload(demo));
    expect(isTriageCandidate(events.find((e) => e.externalId === 'a1b2c3d4-0003'))).toBe(true); // delivered phish
    expect(isTriageCandidate(events.find((e) => e.externalId === 'a1b2c3d4-0002'))).toBe(true); // malware
    expect(isTriageCandidate(events.find((e) => e.externalId === 'a1b2c3d4-0004'))).toBe(false); // blocked spam
  });
  it('classifies a combined Malware,Phish tag as malware and a triage candidate even when blocked', () => {
    const payload = { provider: 'm365', events: [{ NetworkMessageId: 'combo-1', ThreatTypes: 'Malware,Phish', SenderFromAddress: 'a@b', RecipientEmailAddress: 'c@d', Subject: 's', DeliveryAction: 'Blocked', Timestamp: '2026-07-19T08:00:00Z' }] };
    const events = mapM365Events(parseEmailPayload(payload));
    expect(events[0].type).toBe('malware');
    expect(events[0].severity).toBe('CRITICAL');
    expect(isTriageCandidate(events[0])).toBe(true);
  });
  it('skips a record with empty/missing ThreatTypes instead of mapping it into a threat', () => {
    const payload = { provider: 'm365', events: [
      { NetworkMessageId: 'clean-1', ThreatTypes: '', SenderFromAddress: 'a@b', RecipientEmailAddress: 'c@d', Subject: 'clean mail', DeliveryAction: 'Delivered', Timestamp: '2026-07-19T08:00:00Z' },
      { NetworkMessageId: 'clean-2', SenderFromAddress: 'a@b', RecipientEmailAddress: 'c@d', Subject: 'also clean, no ThreatTypes field at all', DeliveryAction: 'Delivered', Timestamp: '2026-07-19T08:00:00Z' },
      { NetworkMessageId: 'threat-1', ThreatTypes: 'Phish', SenderFromAddress: 'a@b', RecipientEmailAddress: 'c@d', Subject: 's', DeliveryAction: 'Blocked', Timestamp: '2026-07-19T08:00:00Z' },
    ] };
    const events = mapM365Events(parseEmailPayload(payload));
    expect(events).toHaveLength(1);
    expect(events[0].externalId).toBe('threat-1');
  });
  it('maps an unmapped DeliveryAction to delivered (fail alarming, not fail safe)', () => {
    const payload = { provider: 'm365', events: [{ NetworkMessageId: 'unmapped-1', ThreatTypes: 'Phish', SenderFromAddress: 'a@b', RecipientEmailAddress: 'c@d', Subject: 's', DeliveryAction: 'Replaced', Timestamp: '2026-07-19T08:00:00Z' }] };
    const events = mapM365Events(parseEmailPayload(payload));
    expect(events[0].action).toBe('delivered');
  });
});
