import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-edrdb-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

const alert = (over = {}) => ({
  externalId: 'da-1', title: 'Ransomware behavior detected', category: 'ransomware',
  severity: 'CRITICAL', vendorSeverity: 'medium', status: 'active',
  deviceName: 'ws-1', deviceIp: '10.0.0.21', user: 'thandi@demo.co',
  detectedAt: 1750000000000, provider: 'defender',
  triage: { class: 'escalate', reason: 'r', confidence: 90, model: 'm' },
  ...over,
});

describe('edrAlertEvents collection', () => {
  it('creates rows with ids, flattened triage, reviewed=false', () => {
    const { count, rows } = db.createEdrAlerts({ companyId: 'co-A', alerts: [alert()] });
    expect(count).toBe(1);
    expect(rows[0].id).toBeTruthy();
    expect(rows[0].triageClass).toBe('escalate');
    expect(rows[0].reviewed).toBe(false);
  });
  it('lists company-scoped, newest detectedAt first', () => {
    db.createEdrAlerts({ companyId: 'co-A', alerts: [alert({ externalId: 'old', detectedAt: 100 }), alert({ externalId: 'new', detectedAt: 200 })] });
    db.createEdrAlerts({ companyId: 'co-B', alerts: [alert({ externalId: 'other' })] });
    const rows = db.listEdrAlerts('co-A', { limit: 50 });
    expect(rows.map((r) => r.externalId)).toEqual(['new', 'old']);
  });
  it('marks reviewed and persists; null for unknown id', () => {
    const { rows } = db.createEdrAlerts({ companyId: 'co-A', alerts: [alert()] });
    expect(db.markEdrAlertReviewed(rows[0].id).reviewed).toBe(true);
    expect(db.getEdrAlertById(rows[0].id).reviewed).toBe(true);
    expect(db.markEdrAlertReviewed('nope')).toBeNull();
  });
  it('_edrAlertToApi strips companyId, triageModel, createdAt', () => {
    const { rows } = db.createEdrAlerts({ companyId: 'co-A', alerts: [alert()] });
    const dto = db._edrAlertToApi(rows[0]);
    expect(dto.companyId).toBeUndefined();
    expect(dto.triageModel).toBeUndefined();
    expect(dto.createdAt).toBeUndefined();
    expect(dto.id).toBe(rows[0].id);
    expect(dto.triageClass).toBe('escalate');
    expect(dto.vendorSeverity).toBe('medium');
  });
  it('untriaged alerts store null triage fields', () => {
    const { rows } = db.createEdrAlerts({ companyId: 'co-A', alerts: [alert({ triage: null })] });
    expect(rows[0].triageClass).toBeNull();
  });
});
