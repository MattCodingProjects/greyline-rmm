// SP-4 Wave C: shared operator-signing helper for the dispatch paths.
// Both the v2 ActionDrawer (useDispatchAction) and the legacy api.js
// dispatchAction attach an operator signature here so a single, audited
// envelope shape stays byte-identical with server/provenance.js and
// client-agent/provenance.py.
import { getEnrolledKey, signEnvelope } from './operatorSigning'

export type OperatorProvenance = { signer: 'operator'; keyId: string; issuedAt: number; sig: string }

/**
 * Build an operator signature for a dispatch when this browser has an enrolled
 * signing key. Returns the actionId the envelope was signed over plus the
 * provenance block to attach to the request body, or null when no key is
 * enrolled. Signing failures are swallowed (returns null) so dispatch to
 * non-enforced devices is never blocked — the server/agent reject unsigned
 * actions only when the target device requires a signature.
 */
export async function buildOperatorProvenance(
  clientId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<{ actionId: string; provenance: OperatorProvenance } | null> {
  try {
    const key = await getEnrolledKey()
    if (!key) return null
    const actionId = crypto.randomUUID()
    const issuedAt = Date.now()
    const envelope = { actionId, clientId, type, payload: payload || {}, issuedAt, keyId: key.keyId }
    const sig = await signEnvelope(envelope, key.privateKey)
    return { actionId, provenance: { signer: 'operator', keyId: key.keyId, issuedAt, sig } }
  } catch {
    return null
  }
}

/**
 * Build a ready-to-POST /api/actions body for a dispatch, attaching the operator
 * signature + actionId when this browser has an enrolled key. Use this from every
 * action dispatch site so the whole dashboard signs consistently — devices with
 * operatorEnforce reject any unsigned action. `extra` carries non-payload body
 * fields such as `{ wait: true }`.
 */
export async function signedActionBody(
  clientId: string,
  type: string,
  payload: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = { clientId, type, payload, ...extra }
  const signed = await buildOperatorProvenance(clientId, type, payload)
  if (signed) {
    body.actionId = signed.actionId
    body.provenance = signed.provenance
  }
  return body
}
