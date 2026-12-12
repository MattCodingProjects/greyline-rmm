"""Task A2: verify + monotonically pin the PSR-signed backup repo descriptor.
The pin is the authenticated 'my legitimate repo' a compromised monitor can't forge."""
import base64
import json

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import provenance
import backup_pin


def _keypair():
    sk = Ed25519PrivateKey.generate()
    raw_pub = sk.public_key().public_bytes_raw()
    pub_b64url = base64.urlsafe_b64encode(raw_pub).rstrip(b'=').decode()
    return sk, pub_b64url


def _sign(descriptor, sk):
    sig = base64.b64encode(sk.sign(provenance.canonicalize(descriptor))).decode()
    return {'descriptor': descriptor, 'sig': sig}


def _descriptor(issued_at=1000, bucket='cust-a'):
    return {'clientId': 'c-1', 'repo': {'endpoint': 'acct.r2.cloudflarestorage.com', 'bucket': bucket},
            'keyId': 'psr-prod-1', 'issuedAt': issued_at}


def test_valid_descriptor_pins_when_no_prior(tmp_path):
    sk, pub = _keypair()
    pin = str(tmp_path / '.backup_repo_pin.json')
    signed = _sign(_descriptor(1000), sk)
    out = backup_pin.verify_and_pin(signed, pub, pin)
    assert out['issuedAt'] == 1000
    assert backup_pin.pinned_repo(pin) == {'endpoint': 'acct.r2.cloudflarestorage.com', 'bucket': 'cust-a'}


def test_newer_issued_at_replaces_pin(tmp_path):
    sk, pub = _keypair()
    pin = str(tmp_path / '.backup_repo_pin.json')
    backup_pin.verify_and_pin(_sign(_descriptor(1000, 'old'), sk), pub, pin)
    backup_pin.verify_and_pin(_sign(_descriptor(2000, 'new'), sk), pub, pin)
    assert backup_pin.pinned_repo(pin)['bucket'] == 'new'


def test_stale_or_equal_issued_at_keeps_pin(tmp_path):
    sk, pub = _keypair()
    pin = str(tmp_path / '.backup_repo_pin.json')
    backup_pin.verify_and_pin(_sign(_descriptor(2000, 'good'), sk), pub, pin)
    # rollback attempt (older) and replay (equal) both refused
    backup_pin.verify_and_pin(_sign(_descriptor(1000, 'rollback'), sk), pub, pin)
    backup_pin.verify_and_pin(_sign(_descriptor(2000, 'replay'), sk), pub, pin)
    assert backup_pin.pinned_repo(pin)['bucket'] == 'good'


def test_bad_signature_keeps_pin(tmp_path):
    sk, pub = _keypair()
    attacker, _ = _keypair()
    pin = str(tmp_path / '.backup_repo_pin.json')
    backup_pin.verify_and_pin(_sign(_descriptor(1000, 'good'), sk), pub, pin)
    # attacker signs a newer descriptor with the WRONG key
    forged = _sign(_descriptor(3000, 'evil'), attacker)
    backup_pin.verify_and_pin(forged, pub, pin)
    assert backup_pin.pinned_repo(pin)['bucket'] == 'good'  # unchanged


def test_no_baked_key_never_pins(tmp_path):
    sk, pub = _keypair()
    pin = str(tmp_path / '.backup_repo_pin.json')
    out = backup_pin.verify_and_pin(_sign(_descriptor(1000), sk), None, pin)
    assert out is None
    assert backup_pin.pinned_repo(pin) is None


def test_missing_or_garbled_pin_is_none(tmp_path):
    assert backup_pin.pinned_repo(str(tmp_path / 'nope.json')) is None
    bad = tmp_path / 'bad.json'; bad.write_text('{not json')
    assert backup_pin.pinned_repo(str(bad)) is None


def test_pin_file_gets_acl_locked_down(tmp_path, monkeypatch):
    # C1: the pin write must actually invoke the real permission-restriction helper
    # (config._restrict_file_permissions), not a dead getattr loop.
    import config
    called = []
    monkeypatch.setattr(config, '_restrict_file_permissions', lambda p: called.append(p))
    sk, pub = _keypair()
    pin = str(tmp_path / '.backup_repo_pin.json')
    backup_pin.verify_and_pin(_sign(_descriptor(1000), sk), pub, pin)
    assert pin in called


def test_descriptor_clientid_must_match_expected(tmp_path):
    # A1 (agent side): a validly-signed descriptor for ANOTHER device must not pin here.
    sk, pub = _keypair()
    pin = str(tmp_path / '.backup_repo_pin.json')
    d = _descriptor(1000)          # clientId 'c-1'
    out = backup_pin.verify_and_pin(_sign(d, sk), pub, pin, expected_client_id='not-c-1')
    assert out is None
    assert backup_pin.pinned_repo(pin) is None


def test_descriptor_clientid_match_still_pins(tmp_path):
    sk, pub = _keypair()
    pin = str(tmp_path / '.backup_repo_pin.json')
    d = _descriptor(1000)          # clientId 'c-1'
    out = backup_pin.verify_and_pin(_sign(d, sk), pub, pin, expected_client_id='c-1')
    assert out is not None
    assert backup_pin.pinned_repo(pin) is not None
