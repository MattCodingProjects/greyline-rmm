"""agent_decommission handler: disable-autostart runs sync, stop is deferred/detached.

Everything platform-touching is monkeypatched — these tests run on any OS.
"""
import types

import decommission_agent as da


def _no_popen(*a, **k):
    raise AssertionError('Popen must not run in this test')


def test_windows_success_disables_then_schedules_stop(monkeypatch):
    calls = {}
    monkeypatch.setattr(da.platform, 'system', lambda: 'Windows')

    def fake_run(argv, **kw):
        calls['run'] = argv
        return types.SimpleNamespace(returncode=0)

    def fake_popen(cmd, **kw):
        calls['popen'] = cmd
        return None

    monkeypatch.setattr(da.subprocess, 'run', fake_run)
    monkeypatch.setattr(da.subprocess, 'Popen', fake_popen)
    monkeypatch.setattr(da, '_schedule_exit_fallback', lambda: calls.setdefault('fallback', True))

    result = da.agent_decommission({})
    assert result['status'] == 'success'
    assert result['exitCode'] == 0
    assert calls['run'] == ['sc', 'config', 'GreylineAgent', 'start=', 'disabled']
    assert 'sc stop GreylineAgent' in calls['popen']
    # ping is the headless-safe delay (timeout.exe dies without a console stdin)
    assert 'ping -n 4 127.0.0.1' in calls['popen']
    assert 'timeout' not in calls['popen']
    assert calls['fallback'] is True


def test_windows_disable_failure_reports_error_but_still_schedules_stop(monkeypatch):
    calls = {}
    monkeypatch.setattr(da.platform, 'system', lambda: 'Windows')
    monkeypatch.setattr(da.subprocess, 'run',
                        lambda argv, **kw: types.SimpleNamespace(returncode=1))
    monkeypatch.setattr(da.subprocess, 'Popen', lambda cmd, **kw: calls.setdefault('popen', cmd))
    monkeypatch.setattr(da, '_schedule_exit_fallback', lambda: None)

    result = da.agent_decommission({})
    assert result['status'] == 'error'
    assert result['exitCode'] == 1
    assert 'popen' in calls  # stop still scheduled — blocked beats still-running


def test_macos_removes_plist_and_schedules_detached_bootout(monkeypatch):
    calls = {}
    monkeypatch.setattr(da.platform, 'system', lambda: 'Darwin')
    monkeypatch.setattr(da.os, 'remove', lambda p: calls.setdefault('removed', p))
    monkeypatch.setattr(da.subprocess, 'Popen', lambda argv, **kw: calls.setdefault('popen', (argv, kw)))
    monkeypatch.setattr(da, '_schedule_exit_fallback', lambda: None)

    result = da.agent_decommission({})
    assert result['status'] == 'success'
    assert calls['removed'] == '/Library/LaunchDaemons/com.greyline.agent.plist'
    argv, kw = calls['popen']
    assert 'launchctl bootout system/com.greyline.agent' in argv[-1]
    assert kw.get('start_new_session') is True


def test_macos_missing_plist_is_still_success(monkeypatch):
    monkeypatch.setattr(da.platform, 'system', lambda: 'Darwin')

    def raise_missing(p):
        raise FileNotFoundError(p)

    monkeypatch.setattr(da.os, 'remove', raise_missing)
    monkeypatch.setattr(da.subprocess, 'Popen', lambda argv, **kw: None)
    monkeypatch.setattr(da, '_schedule_exit_fallback', lambda: None)
    assert da.agent_decommission({})['status'] == 'success'


def test_unknown_platform_errors_but_schedules_exit(monkeypatch):
    calls = {}
    monkeypatch.setattr(da.platform, 'system', lambda: 'Linux')
    monkeypatch.setattr(da.subprocess, 'Popen', _no_popen)
    monkeypatch.setattr(da, '_schedule_exit_fallback', lambda: calls.setdefault('fallback', True))
    result = da.agent_decommission({})
    assert result['status'] == 'error'
    assert calls['fallback'] is True


def test_windows_disable_exception_still_schedules_stop_and_fallback(monkeypatch):
    calls = {}
    monkeypatch.setattr(da.platform, 'system', lambda: 'Windows')
    monkeypatch.setattr(da.subprocess, 'run',
                        lambda argv, **kw: (_ for _ in ()).throw(
                            da.subprocess.TimeoutExpired(cmd='sc', timeout=15)))
    monkeypatch.setattr(da.subprocess, 'Popen', lambda cmd, **kw: calls.setdefault('popen', cmd))
    monkeypatch.setattr(da, '_schedule_exit_fallback', lambda: calls.setdefault('fallback', True))

    result = da.agent_decommission({})
    assert result['status'] == 'error'
    assert 'popen' in calls  # stop still scheduled despite disable exception
    assert calls['fallback'] is True  # fallback still scheduled


def test_registered_in_action_handler():
    import action_handler as ah
    assert ah._HANDLERS['agent_decommission'] is da.agent_decommission
