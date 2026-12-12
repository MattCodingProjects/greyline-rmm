"""Tests for SP-2 restore operations in backup_agent.py."""
import sys
import json
from unittest.mock import MagicMock, patch

import pytest

sys.modules.setdefault('psutil', MagicMock())
import backup_agent as ba
import backup_pin


class _AnyRepo:
    def __eq__(self, other): return True
    __hash__ = None


@pytest.fixture(autouse=True)
def _authenticated_repo(monkeypatch):
    # Repo-pin enforcement is covered by test_backup_repo_enforcement.py; treat the
    # active repo as authenticated here so restore-op tests reach restic.
    monkeypatch.setattr(backup_pin, 'pinned_repo', lambda _p: _AnyRepo())

CREDS = {'repoUrl': 'r2:repo', 'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'}


def _setup(profile=None):
    ba.configure(profile or {'paths': ['/Users/data'], 'restoreRoot': '/var/tmp/gr'}, CREDS)


def test_list_snapshots_parses_json():
    _setup()
    fake = json.dumps([{'short_id': 'ab12cd', 'time': '2026-06-23T00:00:00Z', 'paths': ['/Users/data']}])
    with patch.object(ba, '_run', return_value={'exitCode': 0, 'stdout': fake, 'stderr': ''}):
        res = ba.list_snapshots()
    assert res['status'] == 'ok'
    assert res['snapshots'][0]['id'] == 'ab12cd'


def test_list_snapshots_no_creds_fails():
    ba.configure(None, None)
    res = ba.list_snapshots()
    assert res['status'] == 'failed'


def test_test_restore_cleans_temp_even_on_failure():
    _setup()
    seen = {}

    def fake_run(argv, env=None, timeout=None):
        seen['target'] = argv[argv.index('--target') + 1]
        return {'exitCode': 1, 'stdout': '', 'stderr': 'boom'}

    with patch.object(ba, '_run', side_effect=fake_run):
        res = ba.test_restore('ab12cd')
    assert res['status'] == 'failed'
    assert not ba.os.path.exists(seen['target'])  # temp removed in finally


def test_restore_to_staging_refuses_unsafe_target():
    # target would be /restores/<id> which is inside source path /restores
    _setup({'paths': ['/restores'], 'restoreRoot': '/restores'})
    with patch.object(ba, '_run') as run:
        res = ba.restore_to_staging('ab12cd')
    assert res['status'] == 'error'
    run.assert_not_called()  # fail-closed: no restic restore ran


def test_restore_to_staging_happy_path_returns_target():
    _setup({'paths': ['/Users/data'], 'restoreRoot': '/var/tmp/gr'})
    with patch.object(ba, '_run', return_value={'exitCode': 0, 'stdout': '', 'stderr': ''}), \
         patch.object(ba.os, 'makedirs'):
        res = ba.restore_to_staging('ab12cd')
    assert res['status'] == 'ok'
    assert res['target'].endswith(ba.os.path.join('gr', 'ab12cd'))


def test_test_restore_rejects_malformed_snapshot_id():
    # Leading-dash id could be read as a restic flag (argv option-injection).
    _setup()
    with patch.object(ba, '_run') as run:
        res = ba.test_restore('--insecure-no-password')
    assert res['status'] == 'error'
    run.assert_not_called()  # re-validated agent-side, never reached restic


def test_restore_to_staging_rejects_malformed_snapshot_id():
    _setup({'paths': ['/Users/data'], 'restoreRoot': '/var/tmp/gr'})
    with patch.object(ba, '_run') as run:
        res = ba.restore_to_staging('-c; rm -rf /')
    assert res['status'] == 'error'
    run.assert_not_called()


def test_restore_ops_accept_latest_and_valid_ids():
    _setup({'paths': ['/Users/data'], 'restoreRoot': '/var/tmp/gr'})
    with patch.object(ba, '_run', return_value={'exitCode': 0, 'stdout': '', 'stderr': ''}), \
         patch.object(ba.os, 'makedirs'):
        assert ba.restore_to_staging('latest')['status'] == 'ok'
        assert ba.restore_to_staging('ab12cd')['status'] == 'ok'


def test_handlers_shape():
    _setup()
    fake = json.dumps([{'short_id': 'ab12cd', 'time': 't', 'paths': []}])
    with patch.object(ba, '_run', return_value={'exitCode': 0, 'stdout': fake, 'stderr': ''}):
        out = ba.backup_snapshots({})
    assert out['status'] == 'success'
    assert json.loads(out['stdout'])[0]['id'] == 'ab12cd'


# ── F11: in-place restore must land OVER the originals ───────────────────────
# restic stores a Windows path C:\Users\x as /C/Users/x — the drive letter
# becomes a leading path component. `restic restore <id> --target C:\` therefore
# writes to C:\C\Users\x and leaves the live data untouched, while exiting 0.
# Measured live 2026-07-29 on the validation VM: 204 files landed in
# C:\C\Users\test\Documents while C:\Users\test\Documents kept 204 .lkfr.

BS = chr(92)  # backslash, spelled this way to keep the assertions readable


def test_inplace_jobs_strip_the_windows_drive_component(monkeypatch):
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    jobs = ba._inplace_restore_jobs([r'C:\Users\test\Documents'])
    assert jobs == [('/C', 'C:' + BS)]


def test_inplace_jobs_dedupe_and_span_multiple_drives(monkeypatch):
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    jobs = ba._inplace_restore_jobs([r'C:\Users\a', r'C:\Users\b', r'D:\data'])
    assert jobs == [('/C', 'C:' + BS), ('/D', 'D:' + BS)]


def test_inplace_jobs_posix_restores_at_root_unchanged(monkeypatch):
    monkeypatch.setattr(ba, '_IS_WINDOWS', False)
    # POSIX has no synthetic drive component: /home/x lands correctly under /.
    assert ba._inplace_restore_jobs(['/home/x', '/srv/data']) == [(None, '/')]


def test_restore_in_place_selects_the_drive_subpath(monkeypatch):
    """The regression test for F11: the restic argv must be `<id>:/C`, not a
    bare `<id>` selecting the whole snapshot."""
    _setup({'paths': [r'C:\Users\test\Documents']})
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(ba, '_assert_pinned_repo', lambda: None)
    monkeypatch.setattr(ba, '_restore_precheck', lambda: None)
    import containment
    monkeypatch.setattr(containment, 'is_isolated', lambda: True)
    monkeypatch.setattr(ba, '_snapshot_source_paths', lambda sid: [r'C:\Users\test\Documents'])
    monkeypatch.setattr(ba.os.path, 'exists', lambda p: True)  # materialised
    calls = []

    def fake_run(argv, env=None, timeout=None):
        calls.append(argv)
        return {'exitCode': 0, 'stdout': '', 'stderr': ''}

    monkeypatch.setattr(ba, '_run', fake_run)
    res = ba.restore_in_place('ab12cd')
    assert res['status'] == 'ok'
    # Exactly ONE restore invocation (other restic calls, e.g. the `ls` used for
    # artifact reporting, are not restores and must not be counted here).
    restores = [c for c in calls if 'restore' in c]
    assert len(restores) == 1
    argv = restores[0]
    assert 'ab12cd:/C' in argv
    assert argv[argv.index('--target') + 1] == 'C:' + BS
    assert 'ab12cd' not in argv  # the bare id would restore to C:\C\...


def test_restore_in_place_fails_closed_when_snapshot_paths_unknown(monkeypatch):
    """Without the snapshot's paths we cannot know which drive component to
    strip — restoring anyway would silently write to the wrong place."""
    _setup({'paths': [r'C:\Users\test\Documents']})
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(ba, '_assert_pinned_repo', lambda: None)
    monkeypatch.setattr(ba, '_restore_precheck', lambda: None)
    import containment
    monkeypatch.setattr(containment, 'is_isolated', lambda: True)
    monkeypatch.setattr(ba, '_snapshot_source_paths', lambda sid: [])
    with patch.object(ba, '_run') as run:
        res = ba.restore_in_place('ab12cd')
    assert res['status'] == 'error'
    run.assert_not_called()


def test_restore_in_place_rejects_exit_zero_that_restored_nothing(monkeypatch):
    """restic exits 0 for a restore that lands anywhere. Success must mean the
    files actually materialised at their original paths."""
    _setup({'paths': [r'C:\Users\test\Documents']})
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(ba, '_assert_pinned_repo', lambda: None)
    monkeypatch.setattr(ba, '_restore_precheck', lambda: None)
    import containment
    monkeypatch.setattr(containment, 'is_isolated', lambda: True)
    monkeypatch.setattr(ba, '_snapshot_source_paths', lambda sid: [r'C:\Users\test\Documents'])
    monkeypatch.setattr(ba.os.path, 'exists', lambda p: False)  # nothing landed
    monkeypatch.setattr(ba, '_run',
                        lambda argv, env=None, timeout=None: {'exitCode': 0, 'stdout': '', 'stderr': ''})
    res = ba.restore_in_place('ab12cd')
    assert res['status'] == 'failed'
    assert 'materialise' in (res.get('error') or '').lower()


# ── F5: report the encrypted artifacts a restore could not overwrite ──────────
# `restic restore` recreates the clean originals but does not remove files added
# after the snapshot, so the ransomware's encrypted copies survive (the live run
# left 201 recovered files alongside 204 .lkfr). We REPORT them; we never delete
# them. Deleting user files by an attacker-chosen pattern would be a new
# destructive primitive, and the operator needs to know, not be surprised.

def test_restic_path_maps_back_to_a_windows_path(monkeypatch):
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    assert ba._restic_path_to_local('/C/Users/test/Documents/a.docx') == r'C:\Users\test\Documents\a.docx'


def test_restic_path_is_identity_on_posix(monkeypatch):
    monkeypatch.setattr(ba, '_IS_WINDOWS', False)
    assert ba._restic_path_to_local('/home/x/a.txt') == '/home/x/a.txt'


def test_artifacts_are_files_the_snapshot_does_not_contain(tmp_path):
    kept = tmp_path / 'doc.docx'          # in the snapshot -> restored, not an artifact
    left = tmp_path / 'doc.docx.lkfr'     # NOT in the snapshot -> encrypted leftover
    kept.write_text('clean')
    left.write_text('encrypted')
    snap = {ba._cmp_path(str(kept))}

    res = ba._post_restore_artifacts([str(tmp_path)], snap)

    assert res['count'] == 1
    assert res['extensions'] == {'.lkfr': 1}
    assert str(left) in res['sample']


def test_artifacts_unknown_when_snapshot_cannot_be_listed(tmp_path):
    """Must not report a confident 0 when we could not actually check."""
    assert ba._post_restore_artifacts([str(tmp_path)], None) is None


def test_restore_in_place_reports_artifacts(monkeypatch, tmp_path):
    src = tmp_path / 'Documents'
    src.mkdir()
    (src / 'a.docx').write_text('clean')
    (src / 'a.docx.lkfr').write_text('encrypted')
    _setup({'paths': [str(src)]})
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(ba, '_assert_pinned_repo', lambda: None)
    monkeypatch.setattr(ba, '_restore_precheck', lambda: None)
    import containment
    monkeypatch.setattr(containment, 'is_isolated', lambda: True)
    monkeypatch.setattr(ba, '_snapshot_source_paths', lambda sid: [str(src)])
    monkeypatch.setattr(ba, '_snapshot_file_paths',
                        lambda sid: {ba._cmp_path(str(src / 'a.docx'))})
    monkeypatch.setattr(ba, '_run',
                        lambda argv, env=None, timeout=None: {'exitCode': 0, 'stdout': '', 'stderr': ''})

    res = ba.restore_in_place('ab12cd')

    assert res['status'] == 'ok'
    assert res['artifacts']['count'] == 1
    assert res['artifacts']['extensions'] == {'.lkfr': 1}
