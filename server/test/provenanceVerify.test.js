import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
const require = createRequire(import.meta.url);

let prov;
function makeKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const x = publicKey.export({ format: 'jwk' }).x; // base64url raw 32-byte pub
  return { publicKey, privateKey, x };
}
function sign(privateKey, envelope) {
  return crypto.sign(null, Buffer.from(prov.canonicalize(envelope), 'utf8'), privateKey).toString('base64');
}

const ENV = { actionId: 'a1', clientId: 'dev-1', type: 'iisreset', payload: {}, issuedAt: 1750000000000, keyId: 'k1' };

describe('provenance verify', () => {
  let k;
  beforeEach(() => {
    k = makeKey();
    process.env.PSR_PROVENANCE_KEYS = JSON.stringify([{ keyId: 'k1', pub: k.x }]);
    delete require.cache[require.resolve('../provenance.js')];
    prov = require('../provenance.js');
  });

  it('accepts a valid signature', () => {
    expect(prov.verify(ENV, sign(k.privateKey, ENV), 'k1')).toBe(true);
  });
  it('rejects a tampered payload', () => {
    const sig = sign(k.privateKey, ENV);
    expect(prov.verify({ ...ENV, payload: { evil: 1 } }, sig, 'k1')).toBe(false);
  });
  it('rejects an unknown keyId', () => {
    expect(prov.verify(ENV, sign(k.privateKey, ENV), 'nope')).toBe(false);
  });
});
