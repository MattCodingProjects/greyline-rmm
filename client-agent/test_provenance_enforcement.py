"""Tests for the pure provenance gate (SP-4 Wave B, Task 7).

Run: cd client-agent && .venv/bin/python -m pytest test_provenance_enforcement.py -q
"""
import base64
import provenance
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives import serialization

# Pure decision function under test (no socket/threading).
from action_provenance_gate import gate  # created in the implementation step


def _keypair():
    priv = Ed25519PrivateKey.generate()
    raw = priv.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    return priv, base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _signed(priv, key_id, client_id, issued_at):
    env = {
        "actionId": "a1",
        "clientId": client_id,
        "type": "iisreset",
        "payload": {},
        "issuedAt": issued_at,
        "keyId": key_id,
    }
    sig = base64.b64encode(priv.sign(provenance.canonicalize(env))).decode()
    return {
        "actionId": "a1",
        "type": "iisreset",
        "payload": {},
        "clientId": client_id,
        "provenance": {"signer": "psr", "keyId": key_id, "issuedAt": issued_at, "sig": sig},
    }


NOW = 1_750_000_000_000


def test_valid_signature_allows(monkeypatch):
    priv, pub = _keypair()
    keys = [{"keyId": "k1", "pub": pub}]
    action = _signed(priv, "k1", "dev-1", NOW)
    assert gate(action, keys, [], this_client="dev-1", now_ms=NOW, enforce=True) == (True, None)


def test_bad_signature_rejects():
    priv, pub = _keypair()
    keys = [{"keyId": "k1", "pub": pub}]
    action = _signed(priv, "k1", "dev-1", NOW)
    action["payload"] = {"evil": 1}  # tamper after signing
    ok, reason = gate(action, keys, [], this_client="dev-1", now_ms=NOW, enforce=True)
    assert ok is False and reason == "provenance_invalid"


def test_wrong_device_rejects():
    priv, pub = _keypair()
    keys = [{"keyId": "k1", "pub": pub}]
    action = _signed(priv, "k1", "other-dev", NOW)
    assert gate(action, keys, [], this_client="dev-1", now_ms=NOW, enforce=True)[0] is False


def test_stale_rejects():
    priv, pub = _keypair()
    keys = [{"keyId": "k1", "pub": pub}]
    action = _signed(priv, "k1", "dev-1", NOW - 700_000)  # > 10 min
    assert gate(action, keys, [], this_client="dev-1", now_ms=NOW, enforce=True)[0] is False


def test_unsigned_operator_action_allows():
    action = {"actionId": "x", "type": "iisreset", "payload": {}}
    assert gate(action, [], [], this_client="dev-1", now_ms=NOW, enforce=True) == (True, None)


def test_enforce_off_allows_bad_signature():
    priv, pub = _keypair()
    action = _signed(priv, "k1", "dev-1", NOW)
    action["payload"] = {"evil": 1}
    assert (
        gate(action, [{"keyId": "k1", "pub": pub}], [], this_client="dev-1", now_ms=NOW, enforce=False)[0]
        is True
    )


# ---------------------------------------------------------------------------
# Wave C: operator signer + require-signed
# ---------------------------------------------------------------------------

def test_gate_allows_unsigned_when_not_require_signed():
    import action_provenance_gate as g
    action = {"type": "flush_dns", "actionId": "a1", "clientId": "dev-1", "payload": {}}
    allow, reason = g.gate(action, [], [], this_client="dev-1", now_ms=1000,
                           enforce=True, require_signed=False)
    assert allow is True and reason is None


def test_gate_rejects_unsigned_when_require_signed_and_enforce():
    import action_provenance_gate as g
    action = {"type": "reboot", "actionId": "a1", "clientId": "dev-1", "payload": {}}
    allow, reason = g.gate(action, [], [], this_client="dev-1", now_ms=1000,
                           enforce=True, require_signed=True)
    assert allow is False and reason == "provenance_required"


def test_gate_allows_unsigned_when_require_signed_but_killswitch_off():
    import action_provenance_gate as g
    action = {"type": "reboot", "actionId": "a1", "clientId": "dev-1", "payload": {}}
    allow, reason = g.gate(action, [], [], this_client="dev-1", now_ms=1000,
                           enforce=False, require_signed=True)
    assert allow is True


def test_gate_accepts_valid_operator_signature():
    import base64, json, action_provenance_gate as g, provenance
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    sk = Ed25519PrivateKey.generate()
    raw_pub = sk.public_key().public_bytes_raw()
    pub_b64url = base64.urlsafe_b64encode(raw_pub).rstrip(b"=").decode()
    env = {"actionId": "a1", "clientId": "dev-1", "type": "flush_dns", "payload": {}, "issuedAt": 1000, "keyId": "op1"}
    sig = base64.b64encode(sk.sign(provenance.canonicalize(env))).decode()
    action = {"actionId": "a1", "clientId": "dev-1", "type": "flush_dns", "payload": {},
              "provenance": {"signer": "operator", "keyId": "op1", "issuedAt": 1000, "sig": sig}}
    allow, reason = g.gate(action, [], [{"keyId": "op1", "pub": pub_b64url}],
                           this_client="dev-1", now_ms=1000, enforce=True, require_signed=True)
    assert allow is True and reason is None


def test_gate_rejects_tampered_operator_action_when_enforce():
    """Operator-path negative: tampered payload must be rejected with provenance_invalid."""
    import base64, action_provenance_gate as g, provenance
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from cryptography.hazmat.primitives import serialization

    sk = Ed25519PrivateKey.generate()
    raw_pub = sk.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    pub_b64url = base64.urlsafe_b64encode(raw_pub).rstrip(b"=").decode()

    env = {"actionId": "a2", "clientId": "dev-1", "type": "flush_dns", "payload": {}, "issuedAt": 1000, "keyId": "op1"}
    sig = base64.b64encode(sk.sign(provenance.canonicalize(env))).decode()
    action = {"actionId": "a2", "clientId": "dev-1", "type": "flush_dns",
              "payload": {"evil": 1},  # tampered after signing
              "provenance": {"signer": "operator", "keyId": "op1", "issuedAt": 1000, "sig": sig}}

    allow, reason = g.gate(action, [], [{"keyId": "op1", "pub": pub_b64url}],
                           this_client="dev-1", now_ms=1000, enforce=True, require_signed=True)
    assert allow is False and reason == "provenance_invalid"


def test_gate_rejects_operator_action_signed_by_wrong_key_when_enforce():
    """Operator-path negative: action signed by an unknown operator key must be rejected."""
    import base64, action_provenance_gate as g, provenance
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from cryptography.hazmat.primitives import serialization

    # Sign with attacker key
    attacker_sk = Ed25519PrivateKey.generate()
    env = {"actionId": "a3", "clientId": "dev-1", "type": "reboot", "payload": {}, "issuedAt": 1000, "keyId": "op1"}
    sig = base64.b64encode(attacker_sk.sign(provenance.canonicalize(env))).decode()

    # Gate holds a *different* legitimate key under the same keyId
    legit_sk = Ed25519PrivateKey.generate()
    raw_pub = legit_sk.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    pub_b64url = base64.urlsafe_b64encode(raw_pub).rstrip(b"=").decode()

    action = {"actionId": "a3", "clientId": "dev-1", "type": "reboot", "payload": {},
              "provenance": {"signer": "operator", "keyId": "op1", "issuedAt": 1000, "sig": sig}}

    allow, reason = g.gate(action, [], [{"keyId": "op1", "pub": pub_b64url}],
                           this_client="dev-1", now_ms=1000, enforce=True, require_signed=True)
    assert allow is False and reason == "provenance_invalid"


# ── Wave C chatbot signer ───────────────────────────────────────────────────


def _signed_chatbot(priv, key_id, client_id, issued_at):
    env = {
        "actionId": "a1",
        "clientId": client_id,
        "type": "iisreset",
        "payload": {},
        "issuedAt": issued_at,
        "keyId": key_id,
    }
    sig = base64.b64encode(priv.sign(provenance.canonicalize(env))).decode()
    return {
        "actionId": "a1",
        "type": "iisreset",
        "payload": {},
        "clientId": client_id,
        "provenance": {"signer": "chatbot", "keyId": key_id, "issuedAt": issued_at, "sig": sig},
    }


def test_valid_chatbot_signature_allows():
    priv, pub = _keypair()
    keys = [{"keyId": "cb1", "pub": pub}]
    action = _signed_chatbot(priv, "cb1", "dev-1", NOW)
    assert gate(action, [], [], this_client="dev-1", now_ms=NOW, enforce=True, chatbot_keys=keys) == (True, None)


def test_chatbot_signature_satisfies_require_signed():
    priv, pub = _keypair()
    keys = [{"keyId": "cb1", "pub": pub}]
    action = _signed_chatbot(priv, "cb1", "dev-1", NOW)
    assert gate(action, [], [], this_client="dev-1", now_ms=NOW,
                enforce=True, require_signed=True, chatbot_keys=keys) == (True, None)


def test_chatbot_without_keys_rejects_under_enforce():
    priv, _ = _keypair()
    action = _signed_chatbot(priv, "cb1", "dev-1", NOW)
    ok, reason = gate(action, [], [], this_client="dev-1", now_ms=NOW, enforce=True, chatbot_keys=[])
    assert ok is False and reason == "provenance_invalid"


def test_chatbot_keys_do_not_validate_an_operator_signer():
    # Key isolation: a key present in chatbot_keys must not validate an action
    # that claims signer:"operator" (that path only consults operator_keys).
    priv, pub = _keypair()
    cb_keys = [{"keyId": "cb1", "pub": pub}]
    env = {"actionId": "a1", "clientId": "dev-1", "type": "iisreset",
           "payload": {}, "issuedAt": NOW, "keyId": "cb1"}
    sig = base64.b64encode(priv.sign(provenance.canonicalize(env))).decode()
    action = {"actionId": "a1", "type": "iisreset", "payload": {}, "clientId": "dev-1",
              "provenance": {"signer": "operator", "keyId": "cb1", "issuedAt": NOW, "sig": sig}}
    ok, _ = gate(action, [], [], this_client="dev-1", now_ms=NOW, enforce=True, chatbot_keys=cb_keys)
    assert ok is False
