"""Regression for pentest finding C2: isolate_host used
`payload.get('allowHosts') or _default_allow_hosts()`, so an attacker-supplied
allowHosts REPLACED the default and dropped the real monitor host — severing the
management channel (unrecoverable: release_host can never arrive) while allowlisting
an attacker-chosen host for covert C2. The monitor host must ALWAYS be retained."""
import sys
from unittest.mock import MagicMock
sys.modules.setdefault('psutil', MagicMock())

import containment


def _setup(monkeypatch, tmp_path):
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_STATE_PATH', str(tmp_path / 'state.json'))
    monkeypatch.setattr(containment, '_monitor_host', lambda: 'monitor.example.com')
    resolved = []
    monkeypatch.setattr(containment, '_resolve_ips', lambda h: (resolved.append(h) or ['203.0.113.5']))
    monkeypatch.setattr(containment, '_run', lambda argv: {'exitCode': 0, 'stdout': '', 'stderr': ''})
    return resolved


def test_monitor_host_retained_despite_attacker_allowhosts(monkeypatch, tmp_path):
    resolved = _setup(monkeypatch, tmp_path)
    res = containment.isolate_host({'allowHosts': ['attacker.evil']})
    assert res['status'] != 'error'
    assert 'monitor.example.com' in resolved, 'monitor host must always be allowlisted'


def test_attacker_host_cannot_evict_monitor_from_state(monkeypatch, tmp_path):
    _setup(monkeypatch, tmp_path)
    containment.isolate_host({'allowHosts': ['attacker.evil']})
    state = containment._load_state()
    assert 'monitor.example.com' in state.get('allowHosts', [])
