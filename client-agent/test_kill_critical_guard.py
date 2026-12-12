"""Regression for pentest finding C4: the OS-critical safelist was applied only in
the ransomware heuristic loop, so the always-registered kill_process action (and
kill_encryptor with explicit names) would happily `taskkill /IM lsass.exe`, crashing
Windows. The denylist must apply to EVERY explicit kill path."""
import sys
from unittest.mock import MagicMock
sys.modules.setdefault('psutil', MagicMock())

import action_handler as ah
import containment


def _run_captured(calls):
    def fake_run(argv, **kwargs):
        calls.append((argv, kwargs))
        m = MagicMock(); m.returncode = 0; m.stdout = ''; m.stderr = ''
        return m
    return fake_run


import pytest


@pytest.mark.parametrize('name', ['lsass.exe', 'LSASS.EXE', 'services.exe', 'csrss.exe', 'GreylineAgent.exe'])
def test_kill_process_refuses_os_critical_by_name(monkeypatch, name):
    calls = []
    monkeypatch.setattr(ah.subprocess, 'run', _run_captured(calls))
    result = ah.execute({'type': 'kill_process', 'payload': {'name': name}, 'actionId': 'a'})
    assert result['status'] == 'error', f'{name} should be refused'
    assert calls == [], f'no subprocess should run for {name}'


@pytest.mark.parametrize('name', ['WindowServer', 'launchd', 'kernel_task', 'systemd', 'init', 'loginwindow'])
def test_is_critical_process_covers_posix_criticals(name):
    # kill_process/kill_encryptor run cross-platform and the live agent is macOS —
    # the denylist must protect posix OS-critical processes, not just Windows ones.
    assert containment.is_critical_process(name) is True


def test_kill_encryptor_refuses_wildcard_and_critical_names(monkeypatch):
    # taskkill /IM accepts wildcards, so an unvalidated 'lsass*' would match lsass.exe
    # while dodging the exact-name denylist. kill_encryptor must reject wildcards and
    # criticals, and only kill a validated normal name.
    killed = []
    monkeypatch.setattr(containment, '_kill_name', lambda n: (killed.append(n), {'exitCode': 0, 'stdout': '', 'stderr': ''})[1])
    containment.kill_encryptor({'names': ['lsass*', 'lsass.exe', 'ransom.exe']})
    assert 'lsass*' not in killed      # wildcard rejected
    assert 'lsass.exe' not in killed   # critical rejected
    assert 'ransom.exe' in killed      # genuine target still killed


def test_kill_process_still_kills_a_normal_process(monkeypatch):
    calls = []
    monkeypatch.setattr(ah.subprocess, 'run', _run_captured(calls))
    result = ah.execute({'type': 'kill_process', 'payload': {'name': 'notepad.exe'}, 'actionId': 'a'})
    assert result['status'] != 'error'
    assert len(calls) == 1
