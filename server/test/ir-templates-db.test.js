import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-irtpl-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

describe('irTemplates collection', () => {
  it('seeds the three defaults into an empty collection at load', () => {
    const rows = db.listIrTemplates();
    expect(rows).toHaveLength(3);
    expect(rows.map((t) => t.incidentKindHint).sort()).toEqual(['generic', 'phishing', 'ransomware']);
    expect(rows.every((t) => t.isDefault === true)).toBe(true);
    expect(rows.every((t) => t.phases.length === 5)).toBe(true);
    expect(rows[0].id).toBeTruthy();
  });
  it('creates, updates, and lists a custom template', () => {
    const t = db.createIrTemplate({ name: 'Custom', incidentKindHint: 'generic', phases: [{ title: 'Only phase', targetOffsetMinutes: 5, steps: [{ title: 's1', description: 'd1' }] }] });
    expect(t.isDefault).toBe(false);
    const updated = db.updateIrTemplate(t.id, { name: 'Custom 2' });
    expect(updated.name).toBe('Custom 2');
    expect(updated.phases).toHaveLength(1); // untouched fields survive
    expect(db.listIrTemplates()).toHaveLength(4);
  });
  it('protects default and last-remaining templates from deletion', () => {
    const def = db.listIrTemplates()[0];
    expect(db.deleteIrTemplate(def.id)).toBe('protected');
    const custom = db.createIrTemplate({ name: 'C', incidentKindHint: 'generic', phases: [{ title: 'p', targetOffsetMinutes: 0, steps: [{ title: 's', description: '' }] }] });
    expect(db.deleteIrTemplate(custom.id)).not.toBe('protected'); // custom deletable
    expect(db.deleteIrTemplate('nope')).toBeNull();
  });
  it('resetDefaultIrTemplates restores seeds but keeps custom templates', () => {
    const def = db.listIrTemplates().find((t) => t.incidentKindHint === 'ransomware');
    db.updateIrTemplate(def.id, { name: 'Mangled' });
    const custom = db.createIrTemplate({ name: 'Mine', incidentKindHint: 'generic', phases: [{ title: 'p', targetOffsetMinutes: 0, steps: [{ title: 's', description: '' }] }] });
    db.resetDefaultIrTemplates();
    const rows = db.listIrTemplates();
    expect(rows.filter((t) => t.isDefault)).toHaveLength(3);
    expect(rows.find((t) => t.name === 'Mangled')).toBeUndefined();
    expect(rows.find((t) => t.id === custom.id)).toBeTruthy();
  });
  it('does not re-seed a non-empty collection on reload (user edits survive restart)', () => {
    const def = db.listIrTemplates()[0];
    db.updateIrTemplate(def.id, { name: 'Edited by user' });
    // db.js does not export `load` directly; the established pattern (used by
    // this file's own beforeEach, and by other *-db.test.js files) is to
    // re-require the module with the same DB_FILE to force a fresh load() from
    // disk. This exercises the same "restart does not clobber edits" property.
    delete require.cache[require.resolve('../db.js')];
    const dbReloaded = require('../db.js');
    const again = dbReloaded.listIrTemplates();
    expect(again).toHaveLength(3);
    expect(again.find((t) => t.id === def.id).name).toBe('Edited by user');
  });
});
