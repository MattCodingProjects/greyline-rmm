// SP-4 Wave C: per-operator Ed25519 action signing. The private key is a
// non-extractable WebCrypto CryptoKey persisted in IndexedDB; it never leaves
// the browser. canonicalize() MUST stay byte-identical to server/provenance.js
// and client-agent/provenance.py.

const DB_NAME = 'greyline-signing';
const STORE = 'keys';
const RECORD_ID = 'operator';

function sortDeep(v: any): any {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') {
    return Object.keys(v).sort().reduce((acc: any, k) => { acc[k] = sortDeep(v[k]); return acc; }, {});
  }
  return v;
}

export function canonicalize(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(sortDeep(value)));
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isSigningSupported(): boolean {
  return typeof crypto !== 'undefined' && !!crypto.subtle && typeof indexedDB !== 'undefined';
}

let _dbPromise: Promise<IDBDatabase> | null = null;

function idb(): Promise<IDBDatabase> {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        _dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      _dbPromise = null;
      reject(req.error);
    };
  });
  return _dbPromise;
}

async function idbGet(key: string): Promise<any> {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
    tx.onsuccess = () => resolve(tx.result);
    tx.onerror = () => reject(tx.error);
  });
}

async function idbPut(key: string, value: any): Promise<void> {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key);
    tx.onsuccess = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDel(key: string): Promise<void> {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite').objectStore(STORE).delete(key);
    tx.onsuccess = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deriveKeyId(rawPub: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', rawPub));
  return b64url(hash).slice(0, 16);
}

export async function enrollKey(): Promise<{ keyId: string; pub: string }> {
  // extractable=false applies to the PRIVATE key; the public key is always exportable.
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']) as CryptoKeyPair;
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const pub = b64url(rawPub);
  const keyId = await deriveKeyId(rawPub);
  await idbPut(RECORD_ID, { keyId, pub, privateKey: kp.privateKey });
  return { keyId, pub };
}

export async function getEnrolledKey(): Promise<{ keyId: string; privateKey: CryptoKey } | null> {
  const rec = await idbGet(RECORD_ID);
  if (!rec || !rec.keyId || !(rec.privateKey instanceof CryptoKey)) return null;
  return { keyId: rec.keyId, privateKey: rec.privateKey };
}

export async function clearEnrolledKey(): Promise<void> {
  await idbDel(RECORD_ID);
}

export async function signEnvelope(envelope: object, privateKey: CryptoKey): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, canonicalize(envelope)));
  return b64(sig);
}
