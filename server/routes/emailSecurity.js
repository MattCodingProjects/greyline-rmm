const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireScope } = require('../middleware/routePolicy.js');
const { canSeeCompany, requireCompanyId, resolveCompany, actorOf } = require('../middleware/scope.js');
const { ingestEmailEvents } = require('../security/email/ingest.js');
const { buildEmailDigest } = require('../security/email/digestData.js');
const { EmailSchemaError } = require('../security/email/schema.js');

const POLICY = { access: 'session', role: 'any', mfa: 'required' };

router.post('/ingest', requireScope(POLICY), async (req, res) => {
  const company = resolveCompany(req, res, req.body.companyId);
  if (!company) return;
  try {
    const result = await ingestEmailEvents({ rawPayload: req.body.payload, companyId: company.id, actor: actorOf(req), db });
    return res.status(201).json(result);
  } catch (e) {
    if (e instanceof EmailSchemaError) return res.status(422).json({ error: 'invalid_payload', detail: e.message });
    // Express 4 does NOT auto-catch throws from an async handler (no global error middleware here),
    // so re-throwing would crash the whole multi-tenant process. Return an explicit 500, log server-side.
    console.error('[email] ingest failed:', e);
    return res.status(500).json({ error: 'ingest_failed' });
  }
});

router.get('/events', requireScope(POLICY), (req, res) => {
  const companyId = requireCompanyId(req, res, req.query.companyId);
  if (!companyId) return;
  return res.json(db.listEmailEvents(companyId, { limit: 200 }).map(db._emailEventToApi));
});

router.get('/digest', requireScope(POLICY), (req, res) => {
  const company = resolveCompany(req, res, req.query.companyId);
  if (!company) return;
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
  return res.json(buildEmailDigest(company.id, days, db, company.name));
});

router.patch('/events/:id/reviewed', requireScope(POLICY), (req, res) => {
  const ev = db.getEmailEventById(req.params.id);
  if (!ev || !canSeeCompany(req.user, ev.companyId)) return res.status(404).json({ error: 'Event not found' });
  const updated = db.markEmailEventReviewed(req.params.id);
  if (!updated) return res.status(404).json({ error: 'Event not found' });
  db.appendAuditEvent('email_event_reviewed', actorOf(req), { eventId: req.params.id, companyId: ev.companyId });
  return res.json(db._emailEventToApi(updated));
});

module.exports = router;
