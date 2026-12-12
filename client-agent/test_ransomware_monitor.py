# greyline-monitor/client-agent/test_ransomware_monitor.py
"""Tests for ransomware_monitor — canary tier (Tier 1) only."""
import sys
import importlib
import os
import time as _t

import pytest


def _load():
    sys.modules.pop('ransomware_monitor', None)
    return importlib.import_module('ransomware_monitor')


def _write_canary(path, data: bytes):
    """Overwrite a planted canary. Planted canaries are marked hidden on
    Windows and open('wb') on a hidden file raises WinError 5, so clear the
    attributes first (the same trap F1 fixed in the attack simulator)."""
    import subprocess
    if os.name == 'nt':
        subprocess.run(['attrib', '-h', '-r', '-s', str(path)],
                       check=False, capture_output=True)
    with open(str(path), 'wb') as fh:
        fh.write(data)


def _prof(tmp_path, **kw):
    return {'enabled': True, 'paths': [str(tmp_path)], 'threshold': 50, **kw}


def test_plant_creates_hidden_canaries_and_registry(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'canary-registry.json'))
    rm.update_profile(_prof(tmp_path))
    rm.scan()
    files = list(tmp_path.iterdir())
    canaries = [f for f in files if f.name.startswith('.')]
    assert len(canaries) >= 1
    assert os.path.exists(rm._REGISTRY_PATH)


def test_untouched_canaries_emit_no_signal(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile(_prof(tmp_path))
    rm.scan()
    sigs = rm.scan()
    assert [s for s in sigs if s['kind'] == 'ransomware_canary'] == []


def test_tampered_canary_fires_critical(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile(_prof(tmp_path))
    rm.scan()
    canary = next(f for f in tmp_path.iterdir() if f.name.startswith('.'))
    _write_canary(canary, b'ENCRYPTED BY EVIL')
    sigs = rm.scan()
    fired = [s for s in sigs if s['kind'] == 'ransomware_canary']
    assert len(fired) == 1
    assert fired[0]['severity'] == 'CRITICAL'
    assert fired[0]['category'] == 'ransomware'
    assert fired[0]['status'] == 'firing'


def test_deleted_canary_fires_critical(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile(_prof(tmp_path))
    rm.scan()
    next(f for f in tmp_path.iterdir() if f.name.startswith('.')).unlink()
    fired = [s for s in rm.scan() if s['kind'] == 'ransomware_canary']
    assert len(fired) == 1 and fired[0]['severity'] == 'CRITICAL'


def test_canary_resolve_after_restore(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile(_prof(tmp_path))
    rm.scan()
    canary = next(f for f in tmp_path.iterdir() if f.name.startswith('.'))
    original = canary.read_bytes()
    _write_canary(canary, b'bad')
    rm.scan()
    _write_canary(canary, original)
    sigs = rm.scan()
    resolved = [s for s in sigs if s['kind'] == 'ransomware_canary' and s['status'] == 'resolved']
    assert len(resolved) == 1


def test_disabled_profile_scans_nothing(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile({'enabled': False, 'paths': [str(tmp_path)]})
    assert rm.enabled() is False
    assert rm.scan() == []


def test_default_on_when_profile_absent(tmp_path, monkeypatch):
    rm = _load()
    assert rm.enabled() is True


def test_kill_switch_env_disables(tmp_path, monkeypatch):
    monkeypatch.setenv('RANSOMWARE_DETECTION', 'off')
    rm = _load()
    rm.update_profile(_prof(tmp_path))
    assert rm.enabled() is False
    assert rm.scan() == []


def test_unreadable_dir_does_not_crash(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile({'enabled': True, 'paths': [str(tmp_path / 'nonexistent')]})
    assert rm.scan() == []


def test_missing_registry_replants(tmp_path, monkeypatch):
    rm = _load()
    reg = str(tmp_path / 'reg.json')
    monkeypatch.setattr(rm, '_REGISTRY_PATH', reg)
    rm.update_profile(_prof(tmp_path))
    rm.scan()
    os.remove(reg)
    rm.scan()
    assert os.path.exists(reg)


def test_preexisting_canary_file_does_not_false_fire(tmp_path, monkeypatch):
    """Stale files left by a prior install must not trigger a false CRITICAL.

    Fix 1: _plant_canaries now always overwrites on first registration so the
    on-disk content always matches the canonical hash baseline.
    """
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile(_prof(tmp_path))
    # Pre-create files at the canary paths with wrong/stale content before
    # any scan has run (simulates leftover files from a prior agent install).
    for name in rm._CANARY_NAMES[:rm._CANARIES_PER_DIR]:
        (tmp_path / name).write_text('stale content from a prior install')
    # First scan: registers canaries, overwrites stale files to canonical content.
    sigs = rm.scan()
    assert [s for s in sigs if s['kind'] == 'ransomware_canary'] == []
    # Second scan: on-disk content now matches baseline — still no signal.
    sigs2 = rm.scan()
    assert [s for s in sigs2 if s['kind'] == 'ransomware_canary'] == []


def test_transient_permission_error_does_not_fire(tmp_path, monkeypatch):
    """A transient PermissionError reading a canary must not emit a signal.

    Fix 3: the OSError catch in _check_canaries (non-FileNotFoundError) keeps
    prior state instead of treating the read failure as tampering.
    """
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile(_prof(tmp_path))
    # Plant canaries with a clean first scan.
    rm.scan()

    # Patch _hash so the first call raises PermissionError (simulating an
    # unreadable canary file via the read path), then restore normal behaviour.
    original_hash = rm._hash
    call_count = [0]

    def _hash_once_broken(data: bytes) -> str:
        call_count[0] += 1
        if call_count[0] == 1:
            raise PermissionError('simulated transient I/O error')
        return original_hash(data)

    monkeypatch.setattr(rm, '_hash', _hash_once_broken)
    # Scan with one broken read — must emit NO ransomware signal.
    sigs = rm.scan()
    assert [s for s in sigs if s['kind'] == 'ransomware_canary'] == []

    # Restore normal _hash and confirm a clean scan still emits nothing.
    monkeypatch.setattr(rm, '_hash', original_hash)
    sigs2 = rm.scan()
    assert [s for s in sigs2 if s['kind'] == 'ransomware_canary'] == []


# ---------------------------------------------------------------------------
# Mass-change heuristic (Tier 2) tests
# ---------------------------------------------------------------------------


def test_mass_change_over_threshold_fires_warning(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile({'enabled': True, 'paths': [str(tmp_path)], 'threshold': 5})
    rm.scan()  # plant canaries first (so they exist + are excluded)
    rm._last_mass_change_scan_at = 0.0  # reset throttle for test
    now = _t.time()
    for i in range(8):
        f = tmp_path / f'doc{i}.txt'; f.write_text('x'); os.utime(f, (now, now))
    sigs = rm.scan(now=now + 1)
    fired = [s for s in sigs if s['kind'] == 'ransomware_mass_change']
    assert len(fired) == 1
    assert fired[0]['severity'] == 'WARNING'
    assert fired[0]['category'] == 'ransomware'
    assert fired[0]['status'] == 'firing'


def test_mass_change_excludes_canaries(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    # threshold above the canary count so canaries alone never trip it
    rm.update_profile({'enabled': True, 'paths': [str(tmp_path)], 'threshold': 4})
    now = _t.time()
    rm.scan()  # plants ~3 canaries with fresh mtimes
    rm._last_mass_change_scan_at = 0.0  # reset throttle for test
    # touch the canary mtimes to 'now' so a naive counter would include them
    for f in tmp_path.iterdir():
        if f.name.startswith('.'):
            os.utime(f, (now, now))
    sigs = rm.scan(now=now + 1)
    # only ~3 canaries changed (< threshold 4) and they're excluded → no mass-change
    assert [s for s in sigs if s['kind'] == 'ransomware_mass_change'] == []


def test_mass_change_under_threshold_silent(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile({'enabled': True, 'paths': [str(tmp_path)], 'threshold': 50})
    rm.scan()
    rm._last_mass_change_scan_at = 0.0  # reset throttle for test
    now = _t.time()
    for i in range(3):
        f = tmp_path / f'doc{i}.txt'; f.write_text('x'); os.utime(f, (now, now))
    assert [s for s in rm.scan(now=now + 1) if s['kind'] == 'ransomware_mass_change'] == []


def test_mass_change_resolves_when_burst_ends(tmp_path, monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile({'enabled': True, 'paths': [str(tmp_path)], 'threshold': 5})
    rm.scan()
    rm._last_mass_change_scan_at = 0.0  # reset throttle for test
    now = _t.time()
    for i in range(8):
        f = tmp_path / f'doc{i}.txt'; f.write_text('x'); os.utime(f, (now, now))
    rm.scan(now=now + 1)               # fires
    rm._last_mass_change_scan_at = 0.0  # reset throttle for test
    later = now + 100000               # files now far older than the window
    sigs = rm.scan(now=later)
    assert any(s['kind'] == 'ransomware_mass_change' and s['status'] == 'resolved' for s in sigs)


def test_mass_change_exactly_at_threshold_fires(tmp_path, monkeypatch):
    rm = _load()
    # Keep registry outside the watched dir so reg.json doesn't count as a changed file.
    reg_dir = tmp_path / '_reg'; reg_dir.mkdir()
    watched = tmp_path / 'watched'; watched.mkdir()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(reg_dir / 'reg.json'))
    rm.update_profile({'enabled': True, 'paths': [str(watched)], 'threshold': 5})
    rm.scan()
    rm._last_mass_change_scan_at = 0.0  # reset throttle for test
    now = _t.time()
    for i in range(5):  # exactly threshold
        f = watched / f'd{i}.txt'; f.write_text('x'); os.utime(f, (now, now))
    assert any(s['kind'] == 'ransomware_mass_change' for s in rm.scan(now=now + 1))


def test_mass_change_one_under_threshold_silent(tmp_path, monkeypatch):
    rm = _load()
    # Keep registry outside the watched dir so reg.json doesn't count as a changed file.
    reg_dir = tmp_path / '_reg'; reg_dir.mkdir()
    watched = tmp_path / 'watched'; watched.mkdir()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(reg_dir / 'reg.json'))
    rm.update_profile({'enabled': True, 'paths': [str(watched)], 'threshold': 5})
    rm.scan()
    rm._last_mass_change_scan_at = 0.0  # reset throttle for test
    now = _t.time()
    for i in range(4):  # threshold - 1
        f = watched / f'd{i}.txt'; f.write_text('x'); os.utime(f, (now, now))
    assert [s for s in rm.scan(now=now + 1) if s['kind'] == 'ransomware_mass_change'] == []


# ---------------------------------------------------------------------------
# Tests for _interactive_user_dirs
# ---------------------------------------------------------------------------

def _fake_users(tmp_path, profiles):
    """Build a fake C:\\Users tree. profiles: {name: [subdirs to create]}."""
    base = tmp_path / 'Users'
    base.mkdir()
    for name, subs in profiles.items():
        (base / name).mkdir()
        for sub in subs:
            (base / name / sub).mkdir()
    return str(base)


def test_interactive_user_dirs_enumerates_real_profiles(tmp_path):
    rm = _load()
    base = _fake_users(tmp_path, {
        'alice': ['Documents', 'Desktop'],
        'bob': ['Documents', 'Desktop'],
    })
    dirs = rm._interactive_user_dirs(users_base=base)
    assert set(dirs) == {
        os.path.join(base, 'alice', 'Documents'),
        os.path.join(base, 'alice', 'Desktop'),
        os.path.join(base, 'bob', 'Documents'),
        os.path.join(base, 'bob', 'Desktop'),
    }


def test_interactive_user_dirs_excludes_denylisted_profiles(tmp_path):
    rm = _load()
    base = _fake_users(tmp_path, {
        'alice': ['Documents'],
        'Public': ['Documents'],
        'Default': ['Documents'],
        'Default User': ['Documents'],
        'systemprofile': ['Documents'],
    })
    dirs = rm._interactive_user_dirs(users_base=base)
    assert dirs == [os.path.join(base, 'alice', 'Documents')]


def test_interactive_user_dirs_excludes_sysprep_and_wdag_profiles(tmp_path):
    """Sysprep staging profiles (defaultuser<N>) and Defender Application
    Guard's profile are not real interactive users — never plant canaries
    there. A stale canary in one of them blocked the post-restore
    clean-verify during the 2026-07-28 live-fire validation (F6)."""
    rm = _load()
    base = _fake_users(tmp_path, {
        'alice': ['Documents'],
        'defaultuser0': ['Documents'],
        'defaultuser1': ['Documents', 'Desktop'],
        'WDAGUtilityAccount': ['Documents'],
    })
    dirs = rm._interactive_user_dirs(users_base=base)
    assert dirs == [os.path.join(base, 'alice', 'Documents')]


def test_is_denylisted_profile_pattern_is_anchored():
    """The sysprep pattern must not swallow real users whose names merely
    contain 'defaultuser' or end in a digit."""
    rm = _load()
    assert rm._is_denylisted_profile('defaultuser0') is True
    assert rm._is_denylisted_profile('DefaultUser12') is True
    assert rm._is_denylisted_profile('WDAGUtilityAccount') is True
    assert rm._is_denylisted_profile('Public') is True
    assert rm._is_denylisted_profile('alice') is False
    assert rm._is_denylisted_profile('defaultuser') is False
    assert rm._is_denylisted_profile('user2') is False
    assert rm._is_denylisted_profile('mydefaultuser0') is False


def test_interactive_user_dirs_default_base_uses_systemdrive(tmp_path, monkeypatch):
    # No users_base arg -> reads %SystemDrive%\Users. Point SystemDrive at a
    # fake drive root so the default-path construction is actually exercised.
    rm = _load()
    drive_root = tmp_path  # stands in for "C:"
    users = drive_root / 'Users'
    (users / 'alice' / 'Documents').mkdir(parents=True)
    monkeypatch.setenv('SystemDrive', str(drive_root))
    dirs = rm._interactive_user_dirs()
    assert dirs == [str(users / 'alice' / 'Documents')]


def test_interactive_user_dirs_skips_profile_without_doc_or_desktop(tmp_path):
    rm = _load()
    base = _fake_users(tmp_path, {'alice': [], 'bob': ['Desktop']})
    dirs = rm._interactive_user_dirs(users_base=base)
    assert dirs == [os.path.join(base, 'bob', 'Desktop')]


def test_interactive_user_dirs_returns_empty_when_base_missing(tmp_path):
    rm = _load()
    dirs = rm._interactive_user_dirs(users_base=str(tmp_path / 'no-such-Users'))
    assert dirs == []


def test_default_paths_windows_uses_interactive_user_dirs(monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm.os, 'name', 'nt')
    monkeypatch.setattr(rm, '_interactive_user_dirs',
                        lambda users_base=None: ['X:/Users/alice/Documents'])
    assert rm._default_paths() == ['X:/Users/alice/Documents']


def test_default_paths_windows_falls_back_to_home_when_empty(monkeypatch, tmp_path):
    rm = _load()
    home = tmp_path / 'home'
    (home / 'Documents').mkdir(parents=True)
    monkeypatch.setattr(rm.os, 'name', 'nt')
    monkeypatch.setattr(rm, '_interactive_user_dirs', lambda users_base=None: [])
    monkeypatch.setattr(rm.pathlib.Path, 'home', staticmethod(lambda: home))
    paths = rm._default_paths()
    assert str(home / 'Documents') in paths
    assert str(home / 'Desktop') not in paths  # Desktop doesn't exist


def test_default_paths_posix_unchanged(monkeypatch, tmp_path):
    rm = _load()
    home = tmp_path / 'home'
    (home / 'Documents').mkdir(parents=True)
    (home / 'Desktop').mkdir(parents=True)
    monkeypatch.setattr(rm.os, 'name', 'posix')
    monkeypatch.setattr(rm.pathlib.Path, 'home', staticmethod(lambda: home))
    paths = rm._default_paths()
    assert paths == [str(home), str(home / 'Documents'), str(home / 'Desktop')]


def test_default_registry_path_windows_uses_programdata(monkeypatch):
    rm = _load()
    programdata = '/test/ProgramData'
    monkeypatch.setattr(rm.os, 'name', 'nt')
    monkeypatch.setenv('ProgramData', programdata)
    p = rm._default_registry_path()
    # On non-Windows (test environment), os.path.join will use forward slashes
    expected = os.path.join(programdata, 'Greyline', 'canary-registry.json')
    assert p == expected


def test_default_registry_path_posix_uses_home_greyline(monkeypatch, tmp_path):
    rm = _load()
    home = tmp_path / 'home'
    home.mkdir()
    monkeypatch.setattr(rm.os, 'name', 'posix')
    monkeypatch.setattr(rm.pathlib.Path, 'home', staticmethod(lambda: home))
    p = rm._default_registry_path()
    assert p == os.path.join(str(home), '.greyline', 'canary-registry.json')


def test_default_registry_path_windows_falls_back_to_programdata_literal(monkeypatch):
    rm = _load()
    monkeypatch.setattr(rm.os, 'name', 'nt')
    monkeypatch.delenv('ProgramData', raising=False)
    p = rm._default_registry_path()
    expected = os.path.join('C:\\ProgramData', 'Greyline', 'canary-registry.json')
    assert p == expected


def test_canary_status_clean(monkeypatch, tmp_path):
    """Read-only check: all in-scope canaries intact returns clean=True, bad=[]"""
    rm = _load()
    good = tmp_path / 'a.txt'
    good.write_bytes(rm._CANARY_CONTENT)
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(tmp_path)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {str(good): rm._hash(rm._CANARY_CONTENT)})
    status = rm.canary_status()
    assert status['clean'] is True and status['bad'] == []


def test_canary_status_detects_tamper(monkeypatch, tmp_path):
    """Read-only check: detects tampered and deleted in-scope canaries"""
    rm = _load()
    bad = tmp_path / 'b.txt'
    bad.write_bytes(b'ENCRYPTED')
    missing = tmp_path / 'gone.txt'
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(tmp_path)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {
        str(bad): rm._hash(rm._CANARY_CONTENT),
        str(missing): rm._hash(rm._CANARY_CONTENT)})
    status = rm.canary_status()
    assert status['clean'] is False
    assert str(bad) in status['bad'] and str(missing) in status['bad']


def test_canary_status_ignores_entries_outside_watched_dirs(monkeypatch, tmp_path):
    """A tampered canary in a directory the agent no longer watches cannot
    fire a live CRITICAL, so it must not veto isolation release either.
    This is F6: a stale defaultuser0 canary held isolation after a fully
    successful restore."""
    rm = _load()
    watched = tmp_path / 'watched'
    stray = tmp_path / 'stray'
    watched.mkdir()
    stray.mkdir()
    good = watched / 'a.txt'
    good.write_bytes(rm._CANARY_CONTENT)
    orphan = stray / 'b.txt'
    orphan.write_bytes(b'ENCRYPTED')
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(watched)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {
        str(good): rm._hash(rm._CANARY_CONTENT),
        str(orphan): rm._hash(rm._CANARY_CONTENT)})
    status = rm.canary_status()
    assert status['clean'] is True
    assert status['bad'] == []
    assert status['ignored'] == 1


def test_canary_status_reports_only_in_scope_tampering(monkeypatch, tmp_path):
    """In-scope tamper still blocks release; the out-of-scope one is not
    reported in bad."""
    rm = _load()
    watched = tmp_path / 'watched'
    stray = tmp_path / 'stray'
    watched.mkdir()
    stray.mkdir()
    bad = watched / 'a.txt'
    bad.write_bytes(b'ENCRYPTED')
    orphan = stray / 'b.txt'
    orphan.write_bytes(b'ENCRYPTED')
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(watched)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {
        str(bad): rm._hash(rm._CANARY_CONTENT),
        str(orphan): rm._hash(rm._CANARY_CONTENT)})
    status = rm.canary_status()
    assert status['clean'] is False
    assert status['bad'] == [str(bad)]
    assert status['ignored'] == 1


def test_canary_status_fails_safe_when_scope_empty(monkeypatch, tmp_path):
    """An empty scope with a non-empty registry means we could not determine
    what this agent protects. SP-C lifts isolation on clean:true, so a host
    we never actually checked must never report clean."""
    rm = _load()
    good = tmp_path / 'a.txt'
    good.write_bytes(rm._CANARY_CONTENT)
    monkeypatch.setattr(rm, '_watched_paths', lambda: [])
    monkeypatch.setattr(rm, '_load_registry', lambda: {str(good): rm._hash(rm._CANARY_CONTENT)})
    status = rm.canary_status()
    assert status['clean'] is False
    assert status['bad'] == []
    assert status['ignored'] == 1


def test_canary_status_empty_scope_and_empty_registry_is_not_clean(monkeypatch):
    """Nothing planted yet — canary_status is only ever called during an SP-C
    incident, which cannot legitimately exist on a host that never planted a
    canary. There is no pre-plant exemption: zero canaries were verified, so
    this must report clean:False like every other "nothing was compared"
    case."""
    rm = _load()
    monkeypatch.setattr(rm, '_watched_paths', lambda: [])
    monkeypatch.setattr(rm, '_load_registry', lambda: {})
    status = rm.canary_status()
    assert status['clean'] is False
    assert status['bad'] == []
    assert status['ignored'] == 0


def test_canary_status_excludes_nonexistent_watched_dir(monkeypatch, tmp_path):
    """scan() skips watched dirs that don't exist on disk, so canary_status
    must too — otherwise the two still disagree for a deleted profile."""
    rm = _load()
    gone = tmp_path / 'gone'          # deliberately never created
    live = tmp_path / 'live'
    live.mkdir()
    good = live / 'a.txt'
    good.write_bytes(rm._CANARY_CONTENT)
    orphan = gone / 'b.txt'
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(live), str(gone)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {
        str(good): rm._hash(rm._CANARY_CONTENT),
        str(orphan): rm._hash(rm._CANARY_CONTENT)})
    status = rm.canary_status()
    assert status['clean'] is True
    assert status['ignored'] == 1


@pytest.mark.skipif(os.name != 'nt', reason='case-insensitive paths are Windows-only')
def test_canary_status_scope_match_is_case_insensitive_on_windows(monkeypatch, tmp_path):
    """A registry path differing from the watched dir only by case is still
    in scope — Windows paths are case-insensitive, and a false miss here
    would silently drop a real canary from the verify."""
    rm = _load()
    watched = tmp_path / 'Watched'
    watched.mkdir()
    good = watched / 'a.txt'
    good.write_bytes(b'ENCRYPTED')
    registry_path = str(good).replace('Watched', 'WATCHED')
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(watched)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {
        registry_path: rm._hash(rm._CANARY_CONTENT)})
    status = rm.canary_status()
    assert status['clean'] is False
    assert status['ignored'] == 0


def test_canary_status_fails_safe_when_registry_empty_but_scope_exists(monkeypatch, tmp_path):
    """A destroyed or corrupt registry must not read as clean. _load_registry
    swallows OSError/JSONDecodeError and returns {}, and the registry lives
    outside the user directories a restic restore repopulates — so an empty
    registry with a real, non-empty scope means we verified nothing, not that
    everything passed."""
    rm = _load()
    watched = tmp_path / 'watched'
    watched.mkdir()
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(watched)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {})
    status = rm.canary_status()
    assert status['clean'] is False
    assert status['bad'] == []
    assert status['ignored'] == 0


def test_canary_status_fails_safe_when_all_entries_out_of_scope(monkeypatch, tmp_path):
    """If every registry entry is out of scope (e.g. paths reconfigured via
    config_update, or Task 1's denylist narrowing enumerated profiles),
    nothing was actually verified this pass. canary_status is read-only and
    does not replant, so this window must not report clean."""
    rm = _load()
    watched = tmp_path / 'watched'
    stray = tmp_path / 'stray'
    watched.mkdir()
    stray.mkdir()
    orphan = stray / 'b.txt'
    orphan.write_bytes(rm._CANARY_CONTENT)
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(watched)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {
        str(orphan): rm._hash(rm._CANARY_CONTENT)})
    status = rm.canary_status()
    assert status['clean'] is False
    assert status['bad'] == []
    assert status['ignored'] == 1


def test_canary_status_all_in_scope_canaries_unreadable_is_not_clean(monkeypatch, tmp_path):
    """Fail-safe 4: an encryptor still holding exclusive handles on the files
    it is rewriting yields a sharing-violation PermissionError on Windows for
    every in-scope canary. That must not read as clean — 'nothing failed'
    because nothing was actually compared is exactly the state this check
    exists to catch, not evidence of health."""
    rm = _load()
    a = tmp_path / 'a.txt'
    b = tmp_path / 'b.txt'
    a.write_bytes(rm._CANARY_CONTENT)
    b.write_bytes(rm._CANARY_CONTENT)
    expected = rm._hash(rm._CANARY_CONTENT)
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(tmp_path)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {str(a): expected, str(b): expected})

    # Patch _hash (called after a successful open+read) so every in-scope
    # canary this pass looks unreadable, scoped to this test only.
    def _hash_always_broken(data: bytes) -> str:
        raise PermissionError('simulated exclusive lock — encryptor mid-write')
    monkeypatch.setattr(rm, '_hash', _hash_always_broken)

    status = rm.canary_status()
    assert status['clean'] is False
    assert status['bad'] == []
    assert status['ignored'] == 0


def test_canary_status_clean_when_one_verified_despite_unreadable_sibling(monkeypatch, tmp_path):
    """One matching in-scope canary is enough evidence to release the host
    even when a sibling in-scope canary is unreadable this pass — proves the
    fail-safe does not over-tighten into a new deadlock."""
    rm = _load()
    unreadable = tmp_path / 'a.txt'
    good = tmp_path / 'b.txt'
    unreadable.write_bytes(rm._CANARY_CONTENT)
    good.write_bytes(rm._CANARY_CONTENT)
    expected = rm._hash(rm._CANARY_CONTENT)
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(tmp_path)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {
        str(unreadable): expected, str(good): expected})

    # dict iteration follows insertion order, so `unreadable` (inserted
    # first) is hashed first — break only that one call, then behave.
    original_hash = rm._hash
    call_count = [0]

    def _hash_first_broken(data: bytes) -> str:
        call_count[0] += 1
        if call_count[0] == 1:
            raise PermissionError('simulated exclusive lock')
        return original_hash(data)

    monkeypatch.setattr(rm, '_hash', _hash_first_broken)

    status = rm.canary_status()
    assert status['clean'] is True
    assert status['bad'] == []
    assert status['ignored'] == 0


def test_canary_status_subdirectory_of_watched_dir_is_out_of_scope(monkeypatch, tmp_path):
    """Scope match is dirname equality, not prefix/subtree containment
    (design spec Fix 1). Every other out-of-scope fixture in this suite is a
    sibling directory, so changing the dirname equality to a
    startswith/subtree check would pass the rest of the suite and silently
    re-open the original F6 bug for nested directories."""
    rm = _load()
    watched = tmp_path / 'watched'
    watched.mkdir()
    nested = watched / 'nested'
    nested.mkdir()
    canary = nested / 'a.txt'
    canary.write_bytes(rm._CANARY_CONTENT)
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(watched)])
    monkeypatch.setattr(rm, '_load_registry',
                         lambda: {str(canary): rm._hash(rm._CANARY_CONTENT)})
    status = rm.canary_status()
    assert status['ignored'] == 1
    assert status['clean'] is False
    assert status['bad'] == []


# ── Tier-2 mass-change walk throttle (battery-drain fix) ─────────────────────
def test_mass_change_walk_throttled_but_canaries_still_run(monkeypatch, tmp_path):
    import ransomware_monitor as rm

    rm._last_mass_change_scan_at = 0.0
    monkeypatch.setattr(rm, 'enabled', lambda: True)
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(tmp_path)])
    monkeypatch.setattr(rm, '_load_registry', lambda: {})
    monkeypatch.setattr(rm, '_save_registry', lambda reg: None)

    canary_calls = {'n': 0}
    walk_calls = {'n': 0}

    def spy_canaries(directory, registry, now, signals):
        canary_calls['n'] += 1

    def spy_plant(directory, registry):
        return False

    def spy_count(now, canary_paths):
        walk_calls['n'] += 1
        return (0, str(tmp_path))   # sub-threshold: no signal

    monkeypatch.setattr(rm, '_check_canaries', spy_canaries)
    monkeypatch.setattr(rm, '_plant_canaries', spy_plant)
    monkeypatch.setattr(rm, '_count_recent_changes', spy_count)

    # First scan: walk runs, canaries run.
    rm.scan(now=1000.0)
    assert walk_calls['n'] == 1
    assert canary_calls['n'] == 1

    # Scan within the interval: walk SKIPPED, canaries still run.
    rm.scan(now=1000.0 + 60)
    assert walk_calls['n'] == 1            # throttled
    assert canary_calls['n'] == 2         # canary detector unaffected

    # Scan after the interval: walk runs again.
    rm.scan(now=1000.0 + rm._MASS_CHANGE_SCAN_INTERVAL + 1)
    assert walk_calls['n'] == 2
    assert canary_calls['n'] == 3


# ── F10: recovery path for a canary encrypted IN PLACE ───────────────────────
# restic restore without --delete only overwrites files present in the
# snapshot, and _plant_canaries replants only when a canary is MISSING. So a
# canary encrypted under its original filename stays tampered forever: a
# permanently firing CRITICAL and a permanent clean:false, with no way out.

def test_rebaseline_restores_in_scope_canary_to_canonical(monkeypatch, tmp_path):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile(_prof(tmp_path))
    rm.scan()  # plant
    canary = next(f for f in tmp_path.iterdir() if f.name.startswith('.gl-'))
    _write_canary(canary, b'ENCRYPTED IN PLACE')
    assert rm.canary_status()['clean'] is False

    res = rm.rebaseline_canaries()

    assert res['count'] >= 1
    assert str(canary) in res['rebaselined']
    assert canary.read_bytes() == rm._CANARY_CONTENT
    assert rm.canary_status()['clean'] is True


def test_rebaseline_leaves_out_of_scope_entries_alone(monkeypatch, tmp_path):
    """Same scoping rule as canary_status (F6): a stale profile's entries are
    not ours to rewrite, and must not be resurrected on disk."""
    rm = _load()
    watched = tmp_path / 'watched'
    stray = tmp_path / 'stray'
    watched.mkdir()
    stray.mkdir()
    orphan = stray / '.gl-0-cache'
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(watched)])
    rm.scan()  # plants only in `watched`
    reg = rm._load_registry()
    reg[str(orphan)] = rm._hash(rm._CANARY_CONTENT)
    rm._save_registry(reg)

    res = rm.rebaseline_canaries()

    assert str(orphan) not in res['rebaselined']
    assert not orphan.exists()  # never created outside the watched set


def test_rebaseline_is_not_called_by_scan_or_status(monkeypatch, tmp_path):
    """Load-bearing: rebaselining must never happen automatically. The
    post-restore verify runs right after a restore — silently re-baselining
    there would make canary_status trivially clean and let release_host fire
    on a host whose data was never recovered."""
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'reg.json'))
    rm.update_profile(_prof(tmp_path))
    rm.scan()
    canary = next(f for f in tmp_path.iterdir() if f.name.startswith('.gl-'))
    _write_canary(canary, b'ENCRYPTED IN PLACE')

    rm.scan()
    assert canary.read_bytes() == b'ENCRYPTED IN PLACE'      # scan did not heal it
    assert rm.canary_status()['clean'] is False              # verify still honest
    assert canary.read_bytes() == b'ENCRYPTED IN PLACE'      # nor did canary_status


def test_rebaseline_no_registry_is_a_safe_noop(monkeypatch, tmp_path):
    rm = _load()
    monkeypatch.setattr(rm, '_REGISTRY_PATH', str(tmp_path / 'nope.json'))
    monkeypatch.setattr(rm, '_watched_paths', lambda: [str(tmp_path)])
    res = rm.rebaseline_canaries()
    assert res['count'] == 0 and res['rebaselined'] == []
