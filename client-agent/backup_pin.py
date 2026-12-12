"""C1 Pillar 2: verify + monotonically pin the PSR-signed backup repo descriptor.

The pin is the agent's authenticated notion of "my legitimate backup repository". It
is written ONLY after a signature check against the monitor-independent baked PSR key,
and only advances (issuedAt strictly newer) — so a compromised monitor can neither
forge it nor roll it back. Both the backup and restore paths refuse any repo that does
not match the pin. Verify-only: the agent never holds a signing key.
"""
import json
import logging
import os
import tempfile

import provenance

logger = logging.getLogger(__name__)


def _read_pin(pin_path: str):
    try:
        with open(pin_path, 'r', encoding='utf-8') as f:
            d = json.load(f)
        return d if isinstance(d, dict) else None
    except Exception:
        return None


def pinned_repo(pin_path: str):
    """Return {endpoint, bucket} from the pinned descriptor, or None if unpinned/garbled."""
    d = _read_pin(pin_path)
    repo = d.get('repo') if isinstance(d, dict) else None
    if isinstance(repo, dict) and repo.get('endpoint') and repo.get('bucket'):
        return {'endpoint': repo['endpoint'], 'bucket': repo['bucket']}
    return None


def _atomic_write(pin_path: str, descriptor: dict) -> None:
    d = os.path.dirname(pin_path) or '.'
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix='.pin-', suffix='.tmp')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(descriptor, f)
        os.replace(tmp, pin_path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    # Lock the pin to SYSTEM/Administrators like .env (Windows), via the same helper
    # config uses for the token/env files. Best-effort — the pin already lives in a
    # SYSTEM-owned dir; this just removes inherited non-admin access.
    try:
        import config
        config._restrict_file_permissions(pin_path)
    except Exception:
        pass


def verify_and_pin(signed, baked_pubkey, pin_path: str, expected_client_id=None):
    """Verify a signed={descriptor, sig} blob against `baked_pubkey` and pin it if it is
    authentic AND strictly newer than the current pin. Returns the effective (new or
    unchanged) descriptor, or None when nothing is pinned. NEVER raises — on any failure
    the existing pin is kept.
    """
    current = _read_pin(pin_path)
    if not baked_pubkey:
        return current  # no trust anchor => subsystem disabled
    try:
        descriptor = signed.get('descriptor') if isinstance(signed, dict) else None
        sig = signed.get('sig') if isinstance(signed, dict) else None
        if not isinstance(descriptor, dict) or not isinstance(sig, str):
            return current
        if not provenance.verify(descriptor, sig, baked_pubkey):
            logger.warning('[backup-pin] descriptor signature invalid — keeping current pin')
            return current
        # Bind to THIS device: a validly-signed descriptor for another clientId must not
        # pin here (defends against a mis-bound descriptor delivered by the monitor).
        if expected_client_id is not None and descriptor.get('clientId') != expected_client_id:
            logger.warning('[backup-pin] descriptor clientId %r != expected %r — refusing',
                           descriptor.get('clientId'), expected_client_id)
            return current
        issued = descriptor.get('issuedAt')
        if not isinstance(issued, (int, float)) or isinstance(issued, bool):
            return current
        cur_issued = current.get('issuedAt') if isinstance(current, dict) else None
        if isinstance(cur_issued, (int, float)) and not isinstance(cur_issued, bool) and issued <= cur_issued:
            logger.warning('[backup-pin] descriptor issuedAt not newer (%s <= %s) — refusing (rollback/replay)',
                           issued, cur_issued)
            return current
        repo = descriptor.get('repo')
        if not (isinstance(repo, dict) and repo.get('endpoint') and repo.get('bucket')):
            return current
        _atomic_write(pin_path, descriptor)
        return descriptor
    except Exception:
        logger.exception('[backup-pin] verify_and_pin failed — keeping current pin')
        return current
