import sys, importlib
import pytest


def _load():
    sys.modules.pop('backup_agent', None)
    return importlib.import_module('backup_agent')


class _AnyRepo:
    """Sentinel that satisfies the pinned-repo check (bool True, == anything)."""
    def __eq__(self, other): return True
    __hash__ = None


@pytest.fixture(autouse=True)
def _authenticated_repo(monkeypatch):
    # Repo-pin enforcement is covered by test_backup_repo_enforcement.py. These tests
    # exercise the restic invocation path, so treat the active repo as authenticated.
    import backup_pin
    monkeypatch.setattr(backup_pin, 'pinned_repo', lambda _p: _AnyRepo())


PROFILE = {'enabled': True, 'level': 'data', 'paths': ['C:/Users'], 'schedule': 'daily',
           'retention': {'daily': 30, 'weekly': 12, 'monthly': 12}, 'repoId': 'cl-1'}
CREDS = {'repoUrl': 's3:https://r2/cl-1', 'resticPassword': 'pw', 'r2KeyId': 'k', 'r2Secret': 's'}


def test_run_backup_invokes_restic_with_repo_and_paths(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(ba, '_vss_snapshot', lambda paths: (['C:/Users'], lambda: None))
    calls = {}
    def fake_run(argv, env=None, timeout=None):
        calls['argv'] = argv; calls['env'] = env
        return {'stdout': 'snapshot abc123 saved', 'stderr': '', 'exitCode': 0}
    monkeypatch.setattr(ba, '_run', fake_run)
    ba.configure(PROFILE, CREDS)
    res = ba.run_backup()
    assert res['status'] == 'ok'
    assert 'backup' in calls['argv']
    assert calls['env']['RESTIC_PASSWORD'] == 'pw'
    assert calls['env']['RESTIC_REPOSITORY'] == 's3:https://r2/cl-1'


def test_run_backup_reports_failure_on_nonzero(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(ba, '_vss_snapshot', lambda paths: (['C:/Users'], lambda: None))
    monkeypatch.setattr(ba, '_run', lambda *a, **k: {'stdout': '', 'stderr': 'repo locked', 'exitCode': 1})
    ba.configure(PROFILE, CREDS)
    res = ba.run_backup()
    assert res['status'] == 'failed'
    assert 'repo locked' in res['error']


def test_unsupported_off_windows(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', False)
    ba.configure(PROFILE, CREDS)
    res = ba.run_backup()
    assert res['status'] == 'failed'
    assert 'windows' in res['error'].lower() or 'unsupported' in res['error'].lower()


def test_run_backup_without_credentials_refuses(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    ba.configure(PROFILE, None)
    res = ba.run_backup()
    assert res['status'] == 'failed'
    assert 'credential' in res['error'].lower()


def test_vss_cleanup_runs_even_on_failure(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    cleaned = {'v': False}
    def snap(paths):
        return (['C:/Users'], lambda: cleaned.__setitem__('v', True))
    monkeypatch.setattr(ba, '_vss_snapshot', snap)
    monkeypatch.setattr(ba, '_run', lambda *a, **k: {'stdout': '', 'stderr': 'boom', 'exitCode': 1})
    ba.configure(PROFILE, CREDS)
    ba.run_backup()
    assert cleaned['v'] is True


def test_run_check_returns_integrity_failed_on_nonzero(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(ba, '_run', lambda *a, **k: {'stdout': '', 'stderr': 'corrupt', 'exitCode': 1})
    ba.configure(PROFILE, CREDS)
    res = ba.run_check()
    assert res['status'] == 'integrity_failed'


def test_run_check_without_credentials_refuses(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    ba.configure(PROFILE, None)
    res = ba.run_check()
    assert res['status'] == 'failed'
    assert 'credential' in res['error'].lower()


def test_backup_run_handler_emits_result_via_sink(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(ba, '_vss_snapshot', lambda paths: (list(paths), lambda: None))
    monkeypatch.setattr(ba, '_run', lambda *a, **k: {'stdout': 'snapshot abc123 saved', 'stderr': '', 'exitCode': 0})
    ba.configure(PROFILE, CREDS)
    sunk = {}
    ba.set_result_sink(lambda res: sunk.update(res))
    ba.backup_run({})
    assert sunk.get('status') == 'ok'
    assert sunk.get('kind') == 'backup'


def test_backup_check_handler_emits_integrity_failed_via_sink(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(ba, '_run', lambda *a, **k: {'stdout': '', 'stderr': 'corrupt', 'exitCode': 1})
    ba.configure(PROFILE, CREDS)
    sunk = {}
    ba.set_result_sink(lambda res: sunk.update(res))
    ba.backup_check({})
    assert sunk.get('status') == 'integrity_failed'


def test_handler_without_sink_does_not_crash(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', False)  # quick failure path, no sink set
    ba.configure(PROFILE, CREDS)
    # _result_sink is None on a fresh load — must not raise
    ba.backup_run({})


def test_set_credentials_keeps_profile(monkeypatch):
    ba = _load()
    ba.configure(PROFILE, None)
    ba.set_credentials(CREDS)
    assert ba.get_profile() == PROFILE   # profile untouched
    # credentials now present → a precheck no longer fails on missing creds
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(ba, '_vss_snapshot', lambda paths: (list(paths), lambda: None))
    monkeypatch.setattr(ba, '_run', lambda *a, **k: {'stdout': 'snapshot deadbe saved', 'stderr': '', 'exitCode': 0})
    assert ba.run_backup()['status'] == 'ok'


def test_r2_host_parses_s3_repo_url():
    ba = _load()
    ba.configure({'paths': ['C:\\d']}, {
        'repoUrl': 's3:https://acc123.r2.cloudflarestorage.com/greyline-c-x',
        'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'})
    assert ba.r2_host() == 'acc123.r2.cloudflarestorage.com'


def test_r2_host_none_without_creds():
    ba = _load()
    ba.configure({'paths': []}, None)
    assert ba.r2_host() is None


def test_r2_host_parses_bare_s3_repo_url():
    ba = _load()
    ba.configure({'paths': ['C:\\d']}, {
        'repoUrl': 's3:acc.r2.cloudflarestorage.com/bucket',
        'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'})
    assert ba.r2_host() == 'acc.r2.cloudflarestorage.com'


def test_in_place_refused_when_not_isolated(monkeypatch):
    ba = _load()
    import containment
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    ba.configure({'paths': ['C:\\Data']}, {'repoUrl': 's3:https://a.r2.cloudflarestorage.com/b', 'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'})
    monkeypatch.setattr(containment, 'is_isolated', lambda: False)
    res = ba.restore_in_place('ab12cd34')
    assert res['status'] == 'error'
    assert 'isolated' in res['error']


def test_in_place_requires_snapshot_id(monkeypatch):
    ba = _load()
    import containment
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    ba.configure({'paths': ['C:\\Data']}, {'repoUrl': 's3:https://a.r2.cloudflarestorage.com/b', 'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'})
    monkeypatch.setattr(containment, 'is_isolated', lambda: True)
    res_empty = ba.restore_in_place('')
    assert res_empty['status'] == 'error'
    assert 'snapshotId' in res_empty['error']
    res_latest = ba.restore_in_place('latest')
    assert res_latest['status'] == 'error'
    assert 'snapshotId' in res_latest['error']


def test_in_place_restores_over_originals_when_isolated(monkeypatch):
    """In-place restore lands over the live data, not in a staging dir.

    NOTE: this test previously asserted `restic restore <id> --target C:\\`
    with a BARE snapshot id, which is precisely the F11 defect — on Windows
    restic stores C:\\Data as /C/Data, so that invocation writes to C:\\C\\Data
    and leaves the originals encrypted while exiting 0. The assertion is now
    the drive-subpath selector.
    """
    ba = _load()
    import containment
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    ba.configure({'paths': ['C:\\Data']}, {'repoUrl': 's3:https://a.r2.cloudflarestorage.com/b', 'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'})
    monkeypatch.setattr(containment, 'is_isolated', lambda: True)
    monkeypatch.setattr(ba, '_snapshot_source_paths', lambda sid: ['C:\\Data'])
    monkeypatch.setattr(ba.os.path, 'exists', lambda p: True)  # materialised
    seen = []
    def mock_run(argv, env=None, timeout=None):
        seen.append(argv)
        return {'exitCode': 0, 'stdout': '', 'stderr': ''}
    monkeypatch.setattr(ba, '_run', mock_run)
    res = ba.restore_in_place('ab12cd34')
    assert res['status'] == 'ok' and res['restored'] is True
    # Filter to the restore: other restic calls (the `ls` behind artifact
    # reporting) are not restores and would mask the assertions below.
    argv = next(c for c in seen if 'restore' in c)
    assert 'ab12cd34:/C' in argv                # drive component stripped
    assert 'ab12cd34' not in argv               # the bare id is the defect
    assert argv[argv.index('--target') + 1] == 'C:' + chr(92)


# Fix 1: Windows-only self-contained guard
def test_in_place_refused_on_non_windows(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', False)
    run_called = []
    monkeypatch.setattr(ba, '_run', lambda *a, **kw: run_called.append(a) or {})
    res = ba.restore_in_place('ab12cd34')
    assert res['status'] == 'error'
    assert 'windows-only' in res['error'].lower() or 'Windows-only' in res['error']
    assert run_called == [], '_run must never be called on non-Windows'


# Fix 2: charset validation (defense-in-depth, behind monitor validator)
def test_in_place_rejects_malformed_snapshot_id(monkeypatch):
    ba = _load()
    import containment
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    ba.configure({'paths': ['C:\\Data']}, {'repoUrl': 's3:https://a.r2.cloudflarestorage.com/b', 'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'})
    monkeypatch.setattr(containment, 'is_isolated', lambda: True)
    run_called = []
    monkeypatch.setattr(ba, '_run', lambda *a, **kw: run_called.append(a) or {})
    for bad_sid in ['../evil', 'ab', 'x' * 65, 'abc!@#']:
        res = ba.restore_in_place(bad_sid)
        assert res['status'] == 'error', f'expected error for sid={bad_sid!r}'
    assert run_called == [], '_run must never be called for malformed sids'


# Fix 3: case-insensitive 'latest' rejection
def test_in_place_rejects_latest_case_insensitive(monkeypatch):
    ba = _load()
    import containment
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    ba.configure({'paths': ['C:\\Data']}, {'repoUrl': 's3:https://a.r2.cloudflarestorage.com/b', 'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'})
    monkeypatch.setattr(containment, 'is_isolated', lambda: True)
    for variant in ['LATEST', 'Latest', 'lAtEsT']:
        res = ba.restore_in_place(variant)
        assert res['status'] == 'error', f'expected error for {variant!r}'
        assert 'snapshotId' in res['error']


# Fix 4: backup_restore_in_place wrapper
def test_backup_restore_in_place_wrapper_valid(monkeypatch):
    ba = _load()
    import containment
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    ba.configure({'paths': ['C:\\Data']}, {'repoUrl': 's3:https://a.r2.cloudflarestorage.com/b', 'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'})
    monkeypatch.setattr(containment, 'is_isolated', lambda: True)
    monkeypatch.setattr(ba, '_run', lambda *a, **kw: {'exitCode': 0, 'stdout': '', 'stderr': ''})
    res = ba.backup_restore_in_place({'snapshotId': 'ab12cd34'})
    assert res.get('exitCode') == 0 or res.get('stdout') is not None  # _ok result


def test_backup_restore_in_place_wrapper_missing_snapshot(monkeypatch):
    ba = _load()
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    ba.configure({'paths': ['C:\\Data']}, {'repoUrl': 's3:https://a.r2.cloudflarestorage.com/b', 'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'})
    res = ba.backup_restore_in_place({})
    assert res.get('exitCode') != 0 or 'error' in str(res.get('stderr', ''))
