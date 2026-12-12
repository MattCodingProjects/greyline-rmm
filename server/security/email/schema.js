class EmailSchemaError extends Error {
  constructor(message) { super(message); this.name = 'EmailSchemaError'; }
}
const MAX_EVENTS = 2000;

function parseEmailPayload(raw) {
  if (!raw || typeof raw !== 'object') throw new EmailSchemaError('payload must be an object');
  const provider = typeof raw.provider === 'string' ? raw.provider : '';
  if (!provider) throw new EmailSchemaError('provider is required');
  if (!Array.isArray(raw.events)) throw new EmailSchemaError('events must be an array');
  if (raw.events.length > MAX_EVENTS) throw new EmailSchemaError(`too many events (max ${MAX_EVENTS})`);
  return { provider, events: raw.events };
}

module.exports = { parseEmailPayload, EmailSchemaError };
