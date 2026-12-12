class AuditSchemaError extends Error {
  constructor(message) { super(message); this.name = 'AuditSchemaError'; }
}

const SEVERITIES = new Set(['INFO', 'WARNING', 'CRITICAL']);
const MAX_FLAGS = 500;

function str(v) { return typeof v === 'string' ? v : undefined; }
function num(v, dflt) { return typeof v === 'number' && Number.isFinite(v) ? v : dflt; }

function parseAuditReport(raw) {
  if (!raw || typeof raw !== 'object') throw new AuditSchemaError('report must be an object');

  const client = raw.client;
  if (!client || typeof client !== 'object') throw new AuditSchemaError('client is required');
  const company_name = str(client.company_name);
  if (!company_name) throw new AuditSchemaError('client.company_name is required');
  const audit_date = str(client.audit_date);
  const auditTs = audit_date ? Date.parse(audit_date) : NaN;
  if (!audit_date || Number.isNaN(auditTs)) throw new AuditSchemaError('client.audit_date is invalid');
  // A future-dated scan would become the permanent "latest" baseline (ordering
  // trusts audit_date) and never read as stale in the POPIA report (L3). Reject
  // it, allowing a small clock-skew tolerance. Mirrors training/schema.js.
  if (auditTs > Date.now() + 24 * 60 * 60 * 1000) throw new AuditSchemaError('client.audit_date may not be in the future');

  const flagsRaw = Array.isArray(raw.flags) ? raw.flags : [];
  if (flagsRaw.length > MAX_FLAGS) throw new AuditSchemaError(`too many flags (max ${MAX_FLAGS})`);
  const flags = flagsRaw.map((f, i) => {
    if (!f || typeof f !== 'object') throw new AuditSchemaError(`flags[${i}] must be an object`);
    if (!SEVERITIES.has(f.severity)) throw new AuditSchemaError(`flags[${i}].severity must be INFO|WARNING|CRITICAL`);
    const category = str(f.category);
    if (!category) throw new AuditSchemaError(`flags[${i}].category is required`);
    const message = str(f.message);
    if (!message) throw new AuditSchemaError(`flags[${i}].message is required`);
    return {
      severity: f.severity,
      category,
      device_ip: str(f.device_ip) ?? null,
      message,
      recommendation: str(f.recommendation) ?? '',
    };
  });

  const summaryRaw = raw.summary && typeof raw.summary === 'object' ? raw.summary : {};
  const summary = {
    ...summaryRaw,
    total_devices: num(summaryRaw.total_devices, 0),
    risk_level: str(summaryRaw.risk_level) ?? 'LOW',
    risk_score: num(summaryRaw.risk_score, 0),
  };

  const meta = raw.scan_metadata && typeof raw.scan_metadata === 'object' ? raw.scan_metadata : {};

  return {
    client: { company_name, audit_date },
    devices: Array.isArray(raw.devices) ? raw.devices : [],
    flags,
    summary,
    scan_metadata: { ...meta, tool_version: str(meta.tool_version) },
  };
}

module.exports = { parseAuditReport, AuditSchemaError };
