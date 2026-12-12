import { it, expect } from 'vitest';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const prov = require('../provenance.js');

function makeKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return { privateKey, x: publicKey.export({ format: 'jwk' }).x };
}

it('verifies a signature against an explicitly supplied key list', () => {
  const k = makeKey();
  const env = { actionId: 'a1', clientId: 'dev-1', type: 'flush_dns', payload: {}, issuedAt: 123, keyId: 'op1' };
  const sig = crypto.sign(null, Buffer.from(prov.canonicalize(env), 'utf8'), k.privateKey).toString('base64');
  expect(prov.verifyWithKeys(env, sig, 'op1', [{ keyId: 'op1', pub: k.x }])).toBe(true);
  expect(prov.verifyWithKeys(env, sig, 'op1', [{ keyId: 'other', pub: k.x }])).toBe(false); // keyId miss
  expect(prov.verifyWithKeys(env, sig, 'op1', [])).toBe(false);                              // no keys
  const tampered = { ...env, type: 'reboot' };
  expect(prov.verifyWithKeys(tampered, sig, 'op1', [{ keyId: 'op1', pub: k.x }])).toBe(false); // payload tamper
});
