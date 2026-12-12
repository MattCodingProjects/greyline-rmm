import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let db;
let dbFile;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-persist-'));
  dbFile = path.join(tmp, 'greyline.json');
  process.env.DB_FILE = dbFile;
  process.env.DB_KEY = 'test-db-key-persist';
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

describe('atomic, durable save', () => {
  it('writes the encrypted store and leaves no stray .tmp', () => {
    db.createCompany({ name: 'Acme' });
    expect(fs.existsSync(dbFile)).toBe(true);
    expect(fs.existsSync(`${dbFile}.tmp`)).toBe(false);
    // encrypted at rest — not raw JSON
    expect(fs.readFileSync(dbFile, 'utf8').trim().startsWith('{')).toBe(false);
  });

  it('snapshots the previous good file to .bak before overwriting', () => {
    db.createCompany({ name: 'First' });          // creates the file
    const firstBytes = fs.readFileSync(dbFile);
    db.createCompany({ name: 'Second' });          // overwrites → .bak captures "first"
    expect(fs.existsSync(`${dbFile}.bak`)).toBe(true);
    // .bak holds the prior version (different from current)
    expect(Buffer.compare(fs.readFileSync(`${dbFile}.bak`), firstBytes)).toBe(0);
  });

  it('reloads persisted data from disk', () => {
    const c = db.createCompany({ name: 'Persisted' });
    delete require.cache[require.resolve('../db.js')];
    const db2 = require('../db.js');
    expect(db2.getCompany(c.id)?.name).toBe('Persisted');
  });
});

describe('recordHeartbeat (debounced)', () => {
  it('updates liveness + metric in memory immediately', () => {
    db.recordHeartbeat('cl-1', { cpu: 42, timestamp: 5000 });
    expect(db.getClient('cl-1').status).toBe('online');
    expect(db.getClient('cl-1').last_seen).toBe(5000);
    expect(db.getLatestMetric('cl-1')).toMatchObject({ cpu: 42 });
  });

  it('flush() persists pending heartbeat state to disk', () => {
    db.recordHeartbeat('cl-2', { cpu: 7, timestamp: 6000 });
    db.flush();
    delete require.cache[require.resolve('../db.js')];
    const db2 = require('../db.js');
    expect(db2.getClient('cl-2')?.last_seen).toBe(6000);
  });
});
