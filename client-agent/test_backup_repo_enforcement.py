"""Tasks B1/B2: backup and restore refuse any repo that doesn't match the pinned,
PSR-signed descriptor. No pin => disabled. Mismatch => refused (no exfil / no restore)."""
import backup_agent as ba
import backup_pin


PINNED = {'endpoint': 'acct.r2.cloudflarestorage.com', 'bucket': 'cust-a'}
MATCH_URL = 's3:https://acct.r2.cloudflarestorage.com/cust-a'
EVIL_URL = 's3:https://attacker.example/evil'


def _setup(monkeypatch, pinned, repo_url):
    ran = []
    monkeypatch.setattr(ba, '_IS_WINDOWS', True)
    monkeypatch.setattr(backup_pin, 'pinned_repo', lambda _p: pinned)
    monkeypatch.setattr(ba, '_credentials', {'repoUrl': repo_url, 'resticPassword': 'x', 'r2KeyId': 'k', 'r2Secret': 's'})
    monkeypatch.setattr(ba, '_profile', {'paths': ['C:\\data'], 'restoreRoot': 'C:\\GreylineRestore'})
    monkeypatch.setattr(ba, '_run', lambda *a, **k: (ran.append(a), {'exitCode': 0, 'stdout': '{}', 'stderr': ''})[1])
    monkeypatch.setattr(ba, '_vss_snapshot', lambda paths: (list(paths), lambda: None))
    return ran


def test_backup_refused_when_no_pin(monkeypatch):
    ran = _setup(monkeypatch, None, MATCH_URL)
    res = ba.run_backup()
    assert res['status'] in ('failed', 'error') and ran == []


def test_backup_refused_on_repo_mismatch(monkeypatch):
    ran = _setup(monkeypatch, PINNED, EVIL_URL)
    res = ba.run_backup()
    assert res['status'] in ('failed', 'error') and ran == []


def test_backup_proceeds_when_repo_matches_pin(monkeypatch):
    ran = _setup(monkeypatch, PINNED, MATCH_URL)
    ba.run_backup()
    assert len(ran) >= 1  # restic backup invoked


def test_restore_in_place_refused_on_repo_mismatch(monkeypatch):
    ran = _setup(monkeypatch, PINNED, EVIL_URL)
    import containment
    monkeypatch.setattr(containment, 'is_isolated', lambda: True)  # pass isolation → reach the repo guard
    res = ba.restore_in_place('abcdef')
    assert res['status'] in ('failed', 'error') and ran == []
    assert 'authenticated' in res['error']  # refused specifically by the repo guard


def test_restore_to_staging_refused_when_no_pin(monkeypatch):
    ran = _setup(monkeypatch, None, MATCH_URL)
    res = ba.restore_to_staging('abcdef')
    assert res['status'] in ('failed', 'error') and ran == []


def test_repo_match_not_fooled_by_endpoint_colon_suffix(monkeypatch):
    # C2: a malicious repoUrl with a ':@evil' suffix on the endpoint must NOT match a clean
    # pin (the old naive colon-strip dropped it and let the pin check pass).
    monkeypatch.setattr(backup_pin, 'pinned_repo',
                        lambda _p: {'endpoint': 'acct.r2.cloudflarestorage.com', 'bucket': 'cust-a'})
    monkeypatch.setattr(ba, '_credentials',
                        {'repoUrl': 's3:https://acct.r2.cloudflarestorage.com:@evil/cust-a'})
    assert ba._assert_pinned_repo() is not None  # refused (endpoint mismatch)
