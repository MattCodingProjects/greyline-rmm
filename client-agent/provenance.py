"""Ed25519 action-provenance verification (SP-4 Wave B, agent side).

Verify-only: the agent never holds a private key. canonicalize() must match the
monitor's server/provenance.js byte-for-byte (Ed25519 is deterministic, so equal
canonical bytes + equal key => equal signature).
"""
import base64
import json

try:
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    from cryptography.exceptions import InvalidSignature
    _HAVE_CRYPTO = True
except Exception:  # dependency missing in an old bundle — verify() will no-op-fail
    _HAVE_CRYPTO = False


def canonicalize(envelope: dict) -> bytes:
    """Return deterministic UTF-8 JSON: recursively sorted keys, no spaces.

    Must produce the same bytes as server/provenance.js canonicalize().
    """
    return json.dumps(envelope, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _b64url_decode(s: str) -> bytes:
    """Decode a base64url string, adding padding as needed."""
    pad = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + pad)


def select_key(keys, key_id: str):
    """Return the pub value for the first entry in keys whose keyId matches key_id.

    Returns None if keys is empty/None or no match found.
    """
    for k in keys or []:
        if k.get("keyId") == key_id:
            return k.get("pub")
    return None


def verify(envelope: dict, sig_b64: str, pub_b64url: str) -> bool:
    """Verify an Ed25519 signature over canonicalize(envelope).

    Args:
        envelope:   the action envelope dict (must match what was signed).
        sig_b64:    standard base64-encoded signature bytes.
        pub_b64url: base64url-encoded Ed25519 public key (raw 32 bytes), padding optional.

    Returns True only when the signature is valid; False on any error or missing input.
    """
    if not _HAVE_CRYPTO or not pub_b64url or not sig_b64:
        return False
    try:
        pub = Ed25519PublicKey.from_public_bytes(_b64url_decode(pub_b64url))
        pub.verify(base64.b64decode(sig_b64), canonicalize(envelope))
        return True
    except (InvalidSignature, ValueError, Exception):
        return False
