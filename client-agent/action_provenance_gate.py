"""Pure provenance decision for an incoming remote_action. No I/O.

Returns (allow: bool, reject_reason: str | None). reject_reason is None when allowed.

SP-4 Wave B — agent side. The gate is kept separate from agent.py so it is
trivially testable without importing socketio/psutil.

Wave C extends the gate to support operator signatures and fail-closed
require-signed mode.
"""
import provenance

PROVENANCE_MAX_AGE_MS = 600_000  # 10 minutes

# C1: the most destructive actions. These are ALWAYS signature-required, may ONLY be
# authorized by PSR, and are verified against the monitor-INDEPENDENT baked PSR key —
# regardless of the per-device operatorEnforce flag. A compromised monitor (which
# supplies psr_keys/operator_keys via config_update) therefore cannot forge them.
# release_host is included so a compromised monitor can't UN-contain a device it was
# never able to forge isolation for (signed-in must imply signed-out).
ALWAYS_SIGNED = frozenset({"backup_restore_in_place", "isolate_host", "release_host"})


def gate(
    action: dict,
    psr_keys: list,
    operator_keys: list,
    this_client: str,
    now_ms: int,
    enforce: bool,
    require_signed: bool = False,
    chatbot_keys: list = None,
    baked_psr_keys: list = None,
) -> tuple:
    """Decide whether to allow execution of a remote_action.

    signer == "psr"      -> verify against psr_keys
    signer == "operator" -> verify against operator_keys
    signer == "chatbot"  -> verify against chatbot_keys
    unsigned/unknown     -> allowed, unless require_signed and enforce (fail-closed)

    enforce=False is the global kill-switch: bad/missing signatures are allowed
    (caller logs). Returns (True, None) to allow, (False, reason) to reject.
    """
    chatbot_keys = chatbot_keys or []
    prov = action.get("provenance")
    signer = prov.get("signer") if isinstance(prov, dict) else None

    # C1 always-signed set: force require-signed, accept ONLY a PSR signature, and
    # verify it against the baked key (never monitor-supplied psr_keys). enforce=False
    # (the device break-glass env, which the monitor can't set) still applies.
    keys_override = None
    if action.get("type") in ALWAYS_SIGNED:
        require_signed = True
        keys_override = baked_psr_keys or []
        if signer != "psr":
            signer = None  # operator/chatbot/unsigned all fail the required-PSR check

    if signer not in ("psr", "operator", "chatbot"):
        if require_signed and enforce:
            return (False, "provenance_required")
        return (True, None)

    keys = (keys_override if keys_override is not None
            else psr_keys if signer == "psr" else operator_keys if signer == "operator" else chatbot_keys)
    env = {
        "actionId": action.get("actionId"),
        "clientId": action.get("clientId", this_client),
        "type": action.get("type"),
        "payload": action.get("payload", {}),
        "issuedAt": prov.get("issuedAt"),
        "keyId": prov.get("keyId"),
    }
    issued_at = prov.get("issuedAt")
    client_id = action.get("clientId", this_client)
    ok = (
        client_id == this_client
        and isinstance(issued_at, int)
        and abs(now_ms - issued_at) <= PROVENANCE_MAX_AGE_MS
        and provenance.verify(env, prov.get("sig"), provenance.select_key(keys, prov.get("keyId")))
    )
    if ok:
        return (True, None)
    if not enforce:
        return (True, None)
    return (False, "provenance_invalid")
