"""Regression for pentest finding C3: restore_to_staging took `restoreRoot` from the
(attacker-influenceable) backup profile unconstrained. _assert_safe_target only blocked
overlap with backup SOURCES — not a jail — so a crafted restoreRoot (C:\\Windows,
%APPDATA%\\...\\Startup, a web root) could drop attacker-named files into a system or
autorun location. restoreRoot must be confined away from protected system directories."""
import sys
from unittest.mock import MagicMock
sys.modules.setdefault('psutil', MagicMock())
import pytest
import backup_agent as ba


def test_assert_safe_restore_root_rejects_system_dir():
    bad = r'C:\Windows\System32' if ba._IS_WINDOWS else '/etc'
    with pytest.raises(ValueError):
        ba._assert_safe_restore_root(bad)


def test_assert_safe_restore_root_rejects_filesystem_root():
    root = 'C:\\' if ba._IS_WINDOWS else '/'
    with pytest.raises(ValueError):
        ba._assert_safe_restore_root(root)


def test_assert_safe_restore_root_accepts_default_staging():
    ba._assert_safe_restore_root(ba._default_restore_root())  # must not raise


def test_assert_safe_restore_root_rejects_web_root():
    bad = r'C:\inetpub\wwwroot' if ba._IS_WINDOWS else '/var/www/html'
    with pytest.raises(ValueError):
        ba._assert_safe_restore_root(bad)


def test_posix_forbidden_roots_do_not_reject_every_path():
    # A '/' entry makes EVERY posix path a subpath of a forbidden root, which would
    # break restore-to-staging on macOS/Linux — including the default staging root.
    # (This bug is invisible on a Windows test box, so assert the posix list directly.)
    assert '/' not in ba._FORBIDDEN_ROOTS_POSIX
    default_posix = '/var/tmp/greyline-restore'
    for p in ba._FORBIDDEN_ROOTS_POSIX:
        assert not (default_posix == p or default_posix.startswith(p.rstrip('/') + '/')), \
            f'default staging root {default_posix} would be wrongly rejected by forbidden {p}'


def test_windows_forbidden_roots_are_not_drive_roots():
    import ntpath
    for p in ba._FORBIDDEN_ROOTS_WINDOWS:
        assert ntpath.dirname(p) != p, f'{p} is a drive root and would reject everything'


def test_restore_to_staging_refuses_system_restoreroot(monkeypatch):
    monkeypatch.setattr(ba, '_credentials', {'repoUrl': 'x', 'resticPassword': 'y'})
    monkeypatch.setattr(ba, '_profile', {'restoreRoot': (r'C:\Windows' if ba._IS_WINDOWS else '/etc'), 'paths': []})
    called = []
    monkeypatch.setattr(ba, '_run', lambda *a, **k: (called.append(a), {'exitCode': 0})[1])
    res = ba.restore_to_staging('abcdef')
    assert res['status'] == 'error'
    assert called == []  # restic must never be invoked
