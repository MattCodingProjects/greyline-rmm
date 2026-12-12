import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-trmod-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

describe('trainingModules collection', () => {
  it('seeds the four default modules on first run', () => {
    const mods = db.listTrainingModules();
    expect(mods).toHaveLength(4);
    expect(mods.map((m) => m.slug).sort()).toEqual(['passwords-mfa', 'phishing-recognition', 'ransomware-basics', 'safe-data-handling-popia']);
    expect(mods.every((m) => m.isDefault && m.id && m.createdAt && m.sections.length > 0)).toBe(true);
  });
  it('does not clobber user edits on reset+reload cycle (seed only when empty)', () => {
    const m = db.listTrainingModules()[0];
    db.updateTrainingModule(m.id, { title: 'Edited title' });
    // simulate a restart: re-require the module (same DB file)
    delete require.cache[require.resolve('../db.js')];
    const db2 = require('../db.js');
    expect(db2.listTrainingModules().find((x) => x.id === m.id).title).toBe('Edited title');
    expect(db2.listTrainingModules()).toHaveLength(4);
  });
  it('creates, updates, and slug-guards custom modules', () => {
    const row = db.createTrainingModule({ slug: 'custom-1', title: 'Custom', summary: 'S', sections: [{ heading: 'H', body: 'B' }] });
    expect(row.id).toBeTruthy();
    expect(row.isDefault).toBe(false);
    expect(db.createTrainingModule({ slug: 'custom-1', title: 'Dup', summary: 'S', sections: [] })).toBe('slug_exists');
    expect(db.updateTrainingModule(row.id, { title: 'Custom 2' }).title).toBe('Custom 2');
    expect(db.updateTrainingModule(row.id, { slug: 'phishing-recognition' })).toBe('slug_exists');
    expect(db.getTrainingModuleBySlug('custom-1').id).toBe(row.id);
  });
  it('protects defaults and the last module from deletion; deletes custom', () => {
    const def = db.listTrainingModules().find((m) => m.isDefault);
    expect(db.deleteTrainingModule(def.id)).toBe('protected');
    const custom = db.createTrainingModule({ slug: 'custom-del', title: 'C', summary: 'S', sections: [] });
    expect(db.deleteTrainingModule(custom.id).id).toBe(custom.id);
    expect(db.deleteTrainingModule('nope')).toBeNull();
  });
  it('caps the library at 30 modules', () => {
    for (let i = db.listTrainingModules().length; i < 30; i++) {
      expect(db.createTrainingModule({ slug: `filler-${i}`, title: 'F', summary: '', sections: [] })).not.toBe('limit');
    }
    expect(db.createTrainingModule({ slug: 'one-too-many', title: 'F', summary: '', sections: [] })).toBe('limit');
  });
  it('reset-defaults restores seeds and keeps custom modules', () => {
    const def = db.listTrainingModules().find((m) => m.slug === 'phishing-recognition');
    db.updateTrainingModule(def.id, { title: 'Vandalised' });
    db.createTrainingModule({ slug: 'custom-keep', title: 'Keep me', summary: 'S', sections: [] });
    const after = db.resetDefaultTrainingModules();
    expect(after.find((m) => m.slug === 'phishing-recognition').title).toBe('Recognising phishing');
    expect(after.find((m) => m.slug === 'custom-keep')).toBeTruthy();
    expect(after.filter((m) => m.isDefault)).toHaveLength(4);
  });
  it('_resetForTests wipes and re-seeds', () => {
    db.createTrainingModule({ slug: 'temp', title: 'T', summary: 'S', sections: [] });
    db._resetForTests();
    expect(db.listTrainingModules()).toHaveLength(4);
  });
});
