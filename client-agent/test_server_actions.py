import sys
import types
from unittest.mock import MagicMock
import pytest

sys.modules.setdefault('psutil', MagicMock())

import server_actions as sa
import action_handler as ah


def _fake_run(recorder):
    """Returns a stub for action_handler._run that records argv and returns success."""
    def fake(argv, **kwargs):
        recorder.append(argv)
        return {'status': 'success', 'stdout': f'ran:{argv[0]}', 'stderr': '', 'exitCode': 0}
    return fake


def test_server_diagnostics_rejects_bad_report():
    r = sa.server_diagnostics({'report': 'bogus'})
    assert r['status'] == 'error'
    assert 'report must be one of' in r['stderr']


def test_server_diagnostics_disk_uses_psutil(monkeypatch):
    fake_psutil = sys.modules['psutil']
    part = types.SimpleNamespace(device='C:\\', mountpoint='C:\\')
    usage = types.SimpleNamespace(total=500*1024**3, used=460*1024**3, free=40*1024**3, percent=92.0)
    monkeypatch.setattr(fake_psutil, 'disk_partitions', lambda all=False: [part])
    monkeypatch.setattr(fake_psutil, 'disk_usage', lambda mp: usage)
    r = sa.server_diagnostics({'report': 'disk'})
    assert r['status'] == 'success'
    assert 'C:' in r['stdout'] and '92%' in r['stdout'] and 'LOW' in r['stdout']


def test_server_diagnostics_status_windows_queries_sc(monkeypatch):
    calls = []
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    monkeypatch.setattr(ah, '_run', _fake_run(calls))
    r = sa.server_diagnostics({'report': 'status', 'service': 'W3SVC'})
    assert r['status'] == 'success'
    assert ['sc.exe', 'query', 'W3SVC'] in calls
    assert ['sc.exe', 'enumdepend', 'W3SVC'] in calls


def test_server_diagnostics_status_rejects_bad_service(monkeypatch):
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    r = sa.server_diagnostics({'report': 'status', 'service': 'bad; name'})
    assert 'invalid service name' in r['stdout']


def test_server_diagnostics_section_error_is_contained(monkeypatch):
    # A psutil explosion in one section must not crash the whole diagnostic.
    fake_psutil = sys.modules['psutil']
    def boom(*a, **k):
        raise RuntimeError('psutil down')
    monkeypatch.setattr(fake_psutil, 'disk_partitions', boom)
    r = sa.server_diagnostics({'report': 'disk'})
    assert r['status'] == 'success'
    assert '(error:' in r['stdout']


def test_disk_cleanup_unsupported_off_windows(monkeypatch):
    monkeypatch.setattr(sa, '_IS_WINDOWS', False)
    r = sa.disk_cleanup({})
    assert r['status'] == 'error'
    assert 'only supported on Windows' in r['stderr']


def test_disk_cleanup_rejects_bad_target(monkeypatch):
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    r = sa.disk_cleanup({'targets': ['temp', 'C:\\Users']})
    assert r['status'] == 'error'
    assert 'targets must be a subset' in r['stderr']


def test_disk_cleanup_reports_freed_space(monkeypatch):
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    # before -> after free space grows by 2G
    frees = iter([10.0, 12.0])
    monkeypatch.setattr(sa, '_system_drive_free_gb', lambda: next(frees))
    monkeypatch.setattr(sa, '_clean_temp', lambda: 'temp: removed 3 entries')
    monkeypatch.setattr(sa, '_clean_wu_cache', lambda: 'wu: removed 1')
    monkeypatch.setattr(sa, '_clean_recycle_bin', lambda: 'recycle_bin: cleared')
    r = sa.disk_cleanup({'targets': ['temp', 'windows_update_cache', 'recycle_bin']})
    assert r['status'] == 'success'
    assert 'freed 2.0G' in r['stdout']
    assert 'temp: removed 3 entries' in r['stdout']


def test_wait_for_service_stopped_polls_until_stopped(monkeypatch):
    seq = iter([
        {'status': 'success', 'stdout': 'STATE : 3 STOP_PENDING', 'stderr': '', 'exitCode': 0},
        {'status': 'success', 'stdout': 'STATE : 1 STOPPED', 'stderr': '', 'exitCode': 0},
    ])
    monkeypatch.setattr(ah, '_run', lambda *a, **k: next(seq))
    import time as _t
    monkeypatch.setattr(_t, 'sleep', lambda _x: None)
    assert sa._wait_for_service_stopped('wuauserv', attempts=5, delay=0) is True


def test_disk_cleanup_rejects_empty_targets(monkeypatch):
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    r = sa.disk_cleanup({'targets': []})
    assert r['status'] == 'error'
    assert 'must not be empty' in r['stderr']


def test_restart_service_tree_rejects_bad_name(monkeypatch):
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    r = sa.restart_service_tree({'name': 'bad name; calc'})
    assert r['status'] == 'error'
    assert 'service name must match' in r['stderr']


def test_restart_service_tree_unsupported_off_windows(monkeypatch):
    monkeypatch.setattr(sa, '_IS_WINDOWS', False)
    r = sa.restart_service_tree({'name': 'W3SVC'})
    assert r['status'] == 'error'
    assert 'only supported on Windows' in r['stderr']


def test_restart_service_tree_uses_restart_service_force(monkeypatch):
    calls = []
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    monkeypatch.setattr(ah, '_run', _fake_run(calls))
    r = sa.restart_service_tree({'name': 'W3SVC'})
    assert r['status'] == 'success'
    joined = ' '.join(calls[0])
    assert 'Restart-Service' in joined and "'W3SVC'" in joined and '-Force' in joined


def test_restart_service_tree_kill_if_hung_path(monkeypatch):
    # First Restart-Service fails; kill_if_hung finds the PID via sc queryex and kills it.
    seq = []

    def fake(argv, timeout=55):
        seq.append(argv)
        if argv[0] == 'powershell':
            return {'status': 'error', 'stdout': '', 'stderr': 'hung', 'exitCode': 1}
        if argv[:2] == ['sc.exe', 'queryex']:
            return {'status': 'success', 'stdout': 'PID : 4321', 'stderr': '', 'exitCode': 0}
        return {'status': 'success', 'stdout': 'ok', 'stderr': '', 'exitCode': 0}

    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    monkeypatch.setattr(ah, '_run', fake)
    r = sa.restart_service_tree({'name': 'W3SVC', 'kill_if_hung': True})
    assert r['status'] == 'success'
    taskkill_i = seq.index(['taskkill', '/F', '/PID', '4321'])
    start_i = seq.index(['sc.exe', 'start', 'W3SVC'])
    assert taskkill_i < start_i, "taskkill must precede sc.exe start"


def test_restart_service_tree_kill_if_hung_no_pid_falls_back_to_err(monkeypatch):
    def fake(argv, timeout=55):
        if argv[0] == 'powershell':
            return {'status': 'error', 'stdout': '', 'stderr': 'hung', 'exitCode': 1}
        # queryex returns output with no PID line
        return {'status': 'success', 'stdout': 'STATE : 4 RUNNING', 'stderr': '', 'exitCode': 0}
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    monkeypatch.setattr(ah, '_run', fake)
    r = sa.restart_service_tree({'name': 'W3SVC', 'kill_if_hung': True})
    assert r['status'] == 'error'
    assert 'failed to restart' in r['stderr']


def test_recycle_app_pool_rejects_bad_pool(monkeypatch):
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    r = sa.recycle_app_pool({'pool': 'bad";pool'})
    assert r['status'] == 'error'
    assert 'pool must match' in r['stderr']


def test_recycle_app_pool_invokes_appcmd(monkeypatch):
    calls = []
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    monkeypatch.setattr(ah, '_run', _fake_run(calls))
    r = sa.recycle_app_pool({'pool': 'DefaultAppPool'})
    assert r['status'] == 'success'
    argv = calls[0]
    assert argv[0].lower().endswith('appcmd.exe')
    assert argv[1:3] == ['recycle', 'apppool']
    assert argv[3] == '/apppool.name:DefaultAppPool'


def test_recycle_app_pool_unsupported_off_windows(monkeypatch):
    monkeypatch.setattr(sa, '_IS_WINDOWS', False)
    assert sa.recycle_app_pool({'pool': 'DefaultAppPool'})['status'] == 'error'


def test_iisreset_invokes_iisreset(monkeypatch):
    calls = []
    monkeypatch.setattr(sa, '_IS_WINDOWS', True)
    monkeypatch.setattr(ah, '_run', _fake_run(calls))
    r = sa.iisreset({})
    assert r['status'] == 'success'
    assert calls[0] == ['iisreset', '/restart']


def test_iisreset_unsupported_off_windows(monkeypatch):
    monkeypatch.setattr(sa, '_IS_WINDOWS', False)
    assert sa.iisreset({})['status'] == 'error'
