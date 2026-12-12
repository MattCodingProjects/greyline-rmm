"""Task A3: on config_update, the agent verifies + pins a PSR-signed backupRepoDescriptor
against the baked key. A bad one leaves the pin untouched."""
import base64
import importlib
import sys

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import provenance
import backup_pin


def _load_agent(monkeypatch, pubkey):
    monkeypatch.setenv('SERVER_URL', 'http://127.0.0.1:3001')
    monkeypatch.setenv('AGENT_KEY', 'k')
    monkeypatch.setenv('CLIENT_ID', 'c-test')
    monkeypatch.setenv('PSR_PROVENANCE_PUBKEY', pubkey)
    for m in ('agent', 'config'):
        sys.modules.pop(m, None)
    return importlib.import_module('agent')


def _signed(sk, bucket='b1', issued=1000):
    d = {'clientId': 'c-test', 'repo': {'endpoint': 'acct.r2.cloudflarestorage.com', 'bucket': bucket},
         'keyId': 'psr-prod-1', 'issuedAt': issued}
    return {'descriptor': d, 'sig': base64.b64encode(sk.sign(provenance.canonicalize(d))).decode()}


def test_config_update_pins_valid_descriptor(monkeypatch, tmp_path):
    sk = Ed25519PrivateKey.generate()
    pub = base64.urlsafe_b64encode(sk.public_key().public_bytes_raw()).rstrip(b'=').decode()
    agent = _load_agent(monkeypatch, pub)
    pin = str(tmp_path / '.backup_repo_pin.json')
    monkeypatch.setattr(agent.config, 'BACKUP_PIN_PATH', pin)
    agent.on_config_update({'backupRepoDescriptor': _signed(sk, 'b1')})
    assert backup_pin.pinned_repo(pin) == {'endpoint': 'acct.r2.cloudflarestorage.com', 'bucket': 'b1'}


def test_config_update_ignores_forged_descriptor(monkeypatch, tmp_path):
    sk = Ed25519PrivateKey.generate()
    attacker = Ed25519PrivateKey.generate()
    pub = base64.urlsafe_b64encode(sk.public_key().public_bytes_raw()).rstrip(b'=').decode()
    agent = _load_agent(monkeypatch, pub)
    pin = str(tmp_path / '.backup_repo_pin.json')
    monkeypatch.setattr(agent.config, 'BACKUP_PIN_PATH', pin)
    agent.on_config_update({'backupRepoDescriptor': _signed(attacker, 'evil')})  # wrong key
    assert backup_pin.pinned_repo(pin) is None
