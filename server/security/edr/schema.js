class EdrSchemaError extends Error {
  constructor(message) { super(message); this.name = 'EdrSchemaError'; }
}
const MAX_ALERTS = 1000; // EDR alert volume ≪ email event volume

function parseEdrPayload(raw) {
  if (!raw || typeof raw !== 'object') throw new EdrSchemaError('payload must be an object');
  const provider = typeof raw.provider === 'string' ? raw.provider : '';
  if (!provider) throw new EdrSchemaError('provider is required');
  if (!Array.isArray(raw.alerts)) throw new EdrSchemaError('alerts must be an array');
  if (raw.alerts.length > MAX_ALERTS) throw new EdrSchemaError(`too many alerts (max ${MAX_ALERTS})`);
  return { provider, alerts: raw.alerts };
}

module.exports = { parseEdrPayload, EdrSchemaError };
