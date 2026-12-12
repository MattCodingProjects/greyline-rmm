"""Tests for provenance.py — Ed25519 canonicalize + verify (SP-4 Wave B, agent side)."""
import base64

import pytest

import provenance

GOLDEN = {
    "keyId": "k1",
    "type": "iisreset",
    "payload": {"b": 2, "a": 1, "nested": {"y": "Y", "x": "X"}},
    "clientId": "dev-1",
    "actionId": "00000000-0000-0000-0000-000000000001",
    "issuedAt": 1750000000000,
}
GOLDEN_STRING = (
    '{"actionId":"00000000-0000-0000-0000-000000000001","clientId":"dev-1",'
    '"issuedAt":1750000000000,"keyId":"k1",'
    '"payload":{"a":1,"b":2,"nested":{"x":"X","y":"Y"}},"type":"iisreset"}'
)


# ---------------------------------------------------------------------------
# canonicalize
# ---------------------------------------------------------------------------

def test_canonicalize_matches_monitor_golden():
    assert provenance.canonicalize(GOLDEN) == GOLDEN_STRING.encode("utf-8")


def test_canonicalize_returns_bytes():
    result = provenance.canonicalize({"z": 1, "a": 2})
    assert isinstance(result, bytes)


def test_canonicalize_sorts_keys():
    result = provenance.canonicalize({"z": 1, "a": 2})
    assert result == b'{"a":2,"z":1}'


def test_canonicalize_compact_no_spaces():
    result = provenance.canonicalize({"x": [1, 2, 3]})
    assert b" " not in result


def test_canonicalize_nested_keys_sorted():
    result = provenance.canonicalize({"outer": {"b": 2, "a": 1}})
    assert result == b'{"outer":{"a":1,"b":2}}'


def test_canonicalize_unicode_passthrough():
    result = provenance.canonicalize({"name": "café"})
    assert result == '{"name":"café"}'.encode("utf-8")


# ---------------------------------------------------------------------------
# select_key
# ---------------------------------------------------------------------------

def test_select_key_returns_pub_for_matching_id():
    keys = [{"keyId": "k1", "pub": "AAAA"}, {"keyId": "k2", "pub": "BBBB"}]
    assert provenance.select_key(keys, "k1") == "AAAA"


def test_select_key_returns_none_for_missing_id():
    keys = [{"keyId": "k1", "pub": "AAAA"}]
    assert provenance.select_key(keys, "k99") is None


def test_select_key_empty_list():
    assert provenance.select_key([], "k1") is None


def test_select_key_none_list():
    assert provenance.select_key(None, "k1") is None


# ---------------------------------------------------------------------------
# verify — Ed25519 round-trip using a freshly generated key pair
# ---------------------------------------------------------------------------

def _make_keypair():
    """Generate an Ed25519 key pair and return (priv_key_obj, pub_b64url)."""
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    priv = Ed25519PrivateKey.generate()
    pub_bytes = priv.public_key().public_bytes_raw()
    pub_b64url = base64.urlsafe_b64encode(pub_bytes).rstrip(b"=").decode()
    return priv, pub_b64url


def _sign(priv_key, envelope):
    sig_bytes = priv_key.sign(provenance.canonicalize(envelope))
    return base64.b64encode(sig_bytes).decode()


def test_verify_valid_signature():
    priv, pub_b64url = _make_keypair()
    sig = _sign(priv, GOLDEN)
    assert provenance.verify(GOLDEN, sig, pub_b64url) is True


def test_verify_wrong_key_returns_false():
    priv, _ = _make_keypair()
    _, other_pub = _make_keypair()
    sig = _sign(priv, GOLDEN)
    assert provenance.verify(GOLDEN, sig, other_pub) is False


def test_verify_tampered_envelope_returns_false():
    priv, pub_b64url = _make_keypair()
    sig = _sign(priv, GOLDEN)
    tampered = {**GOLDEN, "type": "reboot"}
    assert provenance.verify(tampered, sig, pub_b64url) is False


def test_verify_empty_pub_returns_false():
    priv, _ = _make_keypair()
    sig = _sign(priv, GOLDEN)
    assert provenance.verify(GOLDEN, sig, "") is False


def test_verify_empty_sig_returns_false():
    _, pub_b64url = _make_keypair()
    assert provenance.verify(GOLDEN, "", pub_b64url) is False


def test_verify_garbage_sig_returns_false():
    _, pub_b64url = _make_keypair()
    assert provenance.verify(GOLDEN, "notbase64!!", pub_b64url) is False


def test_verify_pub_accepts_unpadded_base64url():
    """Public key with no trailing = padding must still verify."""
    priv, pub_b64url = _make_keypair()
    # strip any padding that may remain
    pub_b64url = pub_b64url.rstrip("=")
    sig = _sign(priv, GOLDEN)
    assert provenance.verify(GOLDEN, sig, pub_b64url) is True
