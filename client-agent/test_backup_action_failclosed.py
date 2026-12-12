"""Task B3: backup_restore_in_place / isolate_host are ALWAYS signature-required,
verified against the BAKED PSR key, regardless of operatorEnforce. A compromised
monitor (which supplies psr_keys via config_update) cannot forge them."""
import base64

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import provenance
import action_provenance_gate as gate_mod


def _keylist():
    sk = Ed25519PrivateKey.generate()
    pub = base64.urlsafe_b64encode(sk.public_key().public_bytes_raw()).rstrip(b'=').decode()
    return sk, [{'keyId': 'psr-prod-1', 'pub': pub}]


def _signed_action(sk, atype='backup_restore_in_place', client='c-1', now_ms=10_000, signer='psr'):
    env = {'actionId': 'a1', 'clientId': client, 'type': atype,
           'payload': {'snapshotId': 'abcdef'}, 'issuedAt': now_ms, 'keyId': 'psr-prod-1'}
    sig = base64.b64encode(sk.sign(provenance.canonicalize(env))).decode()
    return {'actionId': 'a1', 'clientId': client, 'type': atype, 'payload': {'snapshotId': 'abcdef'},
            'provenance': {'signer': signer, 'sig': sig, 'keyId': 'psr-prod-1', 'issuedAt': now_ms}}


def _gate(action, baked, now_ms=10_000, enforce=True, require_signed=False, psr_keys=None):
    return gate_mod.gate(action, psr_keys=psr_keys or [], operator_keys=[], this_client='c-1',
                         now_ms=now_ms, enforce=enforce, require_signed=require_signed,
                         baked_psr_keys=baked)


def test_unsigned_restore_rejected_even_with_operatorenforce_off():
    _, baked = _keylist()
    action = {'actionId': 'a1', 'clientId': 'c-1', 'type': 'backup_restore_in_place', 'payload': {'snapshotId': 'x'}}
    allowed, reason = _gate(action, baked, require_signed=False)  # operatorEnforce OFF
    assert allowed is False and reason == 'provenance_required'


def test_psr_signed_restore_against_baked_key_allowed():
    sk, baked = _keylist()
    allowed, reason = _gate(_signed_action(sk), baked)
    assert allowed is True and reason is None


def test_restore_signed_with_non_baked_key_rejected():
    # Attacker/compromised-monitor key supplied as psr_keys; the BAKED key wins.
    attacker, _ = _keylist()
    _, baked = _keylist()
    action = _signed_action(attacker)  # signed by the wrong key
    allowed, reason = _gate(action, baked, psr_keys=[{'keyId': 'psr-prod-1',
                            'pub': base64.urlsafe_b64encode(attacker.public_key().public_bytes_raw()).rstrip(b'=').decode()}])
    assert allowed is False and reason == 'provenance_invalid'


def test_operator_signed_restore_rejected():
    sk, baked = _keylist()
    action = _signed_action(sk, signer='operator')  # only PSR may authorize
    allowed, reason = _gate(action, baked)
    assert allowed is False


def test_forged_isolate_host_rejected():
    _, baked = _keylist()
    action = {'actionId': 'a1', 'clientId': 'c-1', 'type': 'isolate_host', 'payload': {}}
    allowed, reason = _gate(action, baked)
    assert allowed is False and reason == 'provenance_required'


def test_normal_unsigned_action_unchanged():
    _, baked = _keylist()
    action = {'actionId': 'a1', 'clientId': 'c-1', 'type': 'reboot', 'payload': {}}
    allowed, reason = _gate(action, baked, require_signed=False)  # operatorEnforce off
    assert allowed is True


def test_global_killswitch_allows_unsigned_restore():
    _, baked = _keylist()
    action = {'actionId': 'a1', 'clientId': 'c-1', 'type': 'backup_restore_in_place', 'payload': {}}
    allowed, _ = _gate(action, baked, enforce=False)  # PROVENANCE_ENFORCE=off break-glass
    assert allowed is True


def test_forged_release_host_rejected():
    _, baked = _keylist()
    action = {'actionId': 'a1', 'clientId': 'c-1', 'type': 'release_host', 'payload': {}}
    allowed, reason = _gate(action, baked)
    assert allowed is False and reason == 'provenance_required'
