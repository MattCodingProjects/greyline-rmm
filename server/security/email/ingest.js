const { parseEmailPayload, EmailSchemaError } = require('./schema.js');
const { mapM365Events, isTriageCandidate } = require('./providers/m365.js');
const { triageEmailEvent, defaultEmailTriageDeps } = require('./triage.js');
const { recordSignal } = require('../soc/correlate.js');
const { mapWithConcurrency, serializePerKey } = require('../concurrency.js');

const TRIAGE_CONCURRENCY = 5;
const PROVIDERS = { m365: mapM365Events };

async function _ingestEmailEvents({ rawPayload, companyId, actor, db }, deps = {}) {
  const triageDeps = deps.triageDeps ?? defaultEmailTriageDeps;
  const payload = parseEmailPayload(rawPayload);
  const mapper = PROVIDERS[payload.provider];
  // Schema error (not a plain Error): an unknown provider is a 422-class
  // client mistake, not a server fault. Matches the EDR ingest.
  if (!mapper) throw new EmailSchemaError(`unknown email provider: ${payload.provider}`);
  const events = mapper(payload);

  // Dedup re-uploads: drop events already stored for this company, keyed by
  // (externalId, recipient, action) — the same triple that distinguishes two
  // recipients of one NetworkMessageId with different delivery actions.
  // Two hardening rules over the raw triple:
  //  - M6: when externalId is empty (degraded export / non-string id), the raw
  //    key collapses to `|recipient|action` and merges genuinely-distinct
  //    threats. Fall back to a content key (detectedAt + subject) so distinct
  //    blank-id events stay distinct.
  //  - M4: dedup within THIS payload too, not only against stored rows, so a
  //    single upload containing exact-duplicate rows does not double-count on a
  //    client's POPIA/digest tallies.
  const keyOf = (e) => e.externalId
    ? `${e.externalId}|${e.recipient}|${e.action}`
    : `noid|${e.recipient}|${e.action}|${e.detectedAt}|${e.subject}`;
  const existing = db.listEmailEventsRaw(companyId); // key-set only — order irrelevant, skip the sort
  const seen = new Set(existing.map(keyOf));
  const freshEvents = events.filter((e) => {
    const k = keyOf(e);
    if (seen.has(k)) return false;
    seen.add(k); // an identical row later in the same payload is now also dropped
    return true;
  });

  // Triage only candidate events, bounded concurrency; the rest are logged untriaged.
  const candidates = freshEvents.filter(isTriageCandidate);
  const triageResults = await mapWithConcurrency(candidates, TRIAGE_CONCURRENCY, (e) => triageEmailEvent(e, triageDeps));
  const triageByEvent = new Map(candidates.map((e, j) => [e, triageResults[j]]));
  // Key by event object REFERENCE (candidates share references with freshEvents). NOT
  // externalId: one message to two recipients shares a NetworkMessageId with different
  // delivery actions.
  const toStore = freshEvents.map((e) => {
    let triage = triageByEvent.get(e) ?? null;
    // Prompt-injection floor: sender/subject on a candidate event are attacker-authored,
    // so a candidate (delivered threat / malware / user-reported) may never be classified
    // "routine" by the LLM — floor it to "notable" instead.
    if (triage && isTriageCandidate(e) && triage.class === 'routine') {
      triage = { ...triage, class: 'notable', reason: triage.reason + ' (floored: candidate cannot be routine)' };
    }
    return { ...e, triage };
  });

  const total = toStore.length;
  const blocked = toStore.filter((e) => e.action === 'blocked').length;
  const quarantined = toStore.filter((e) => e.action === 'quarantined').length;
  const delivered = toStore.filter((e) => e.action === 'delivered').length;
  const escalated = toStore.filter((e) => e.triage?.class === 'escalate').length;

  const { rows } = db.createEmailEvents({ companyId, events: toStore });
  // Feed the SOC brain with the stored rows (they carry ids + triageClass).
  for (const row of rows) recordSignal({ kind: 'email_threat', record: row, db }, deps.socDeps);
  db.appendAuditEvent('email_events_ingested', actor || 'system', {
    companyId, provider: payload.provider, total, escalated,
  });
  return { total, blocked, quarantined, delivered, escalated };
}

const companyEmailChains = new Map(); // companyId -> Promise, serializes ingests per company

async function ingestEmailEvents(input, deps = {}) {
  return serializePerKey(companyEmailChains, input.companyId, () => _ingestEmailEvents(input, deps));
}

module.exports = { ingestEmailEvents };
