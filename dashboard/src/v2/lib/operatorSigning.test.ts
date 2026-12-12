import { describe, it, expect } from 'vitest';
import { webcrypto } from 'node:crypto';
import { canonicalize, signEnvelope } from './operatorSigning';

// Ensure crypto.subtle exists in the vitest (node) env.
if (!globalThis.crypto?.subtle) {
  // @ts-expect-error assign node webcrypto
  globalThis.crypto = webcrypto;
}

const GOLDEN = { actionId: 'a1', clientId: 'dev-1', type: 'flush_dns', payload: { b: 2, a: 1 }, issuedAt: 1700000000000, keyId: 'k1' };
const GOLDEN_STR = '{"actionId":"a1","clientId":"dev-1","issuedAt":1700000000000,"keyId":"k1","payload":{"a":1,"b":2},"type":"flush_dns"}';

it('canonicalize matches the cross-impl golden string', () => {
  expect(new TextDecoder().decode(canonicalize(GOLDEN))).toBe(GOLDEN_STR);
});

it('signs an envelope that verifies with the matching public key', async () => {
  const kp = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const sigB64 = await signEnvelope(GOLDEN, kp.privateKey as CryptoKey);
  const sig = Uint8Array.from(atob(sigB64), c => c.charCodeAt(0));
  const ok = await webcrypto.subtle.verify({ name: 'Ed25519' }, kp.publicKey as CryptoKey, sig, canonicalize(GOLDEN));
  expect(ok).toBe(true);
});
