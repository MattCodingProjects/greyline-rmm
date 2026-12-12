import sys, importlib
from unittest.mock import MagicMock


def _load_agent(monkeypatch):
    monkeypatch.setenv('SERVER_URL', 'http://127.0.0.1:3001')
    monkeypatch.setenv('AGENT_KEY', 'k')
    monkeypatch.setenv('CLIENT_ID', 'c-test')
    for m in list(sys.modules):
        if m in ('agent', 'config'):
            del sys.modules[m]
    return importlib.import_module('agent')


def test_async_action_runs_in_thread(monkeypatch):
    agent = _load_agent(monkeypatch)
    captured = {}
    class FakeThread:
        def __init__(self, target=None, args=(), daemon=None):
            captured['target'] = target; captured['args'] = args
        def start(self):
            captured['target'](*captured['args'])
    monkeypatch.setattr(agent.threading, 'Thread', FakeThread)
    monkeypatch.setattr(agent.action_handler, 'execute', lambda d: {'status': 'success', 'stdout': 'ok', 'stderr': '', 'exitCode': 0})
    emitted = {}
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data: emitted.update({'ev': ev, 'data': data}))

    agent.on_remote_action({'actionId': 'a1', 'type': 'update_all', 'payload': {}})

    assert captured.get('target') is not None
    assert emitted['ev'] == 'action_result'
    assert emitted['data']['actionId'] == 'a1'
    assert emitted['data']['type'] == 'update_all'


def test_sync_action_emits_inline_no_thread(monkeypatch):
    agent = _load_agent(monkeypatch)
    thread_used = {'spawned': False}
    class FakeThread:
        def __init__(self, *a, **k): thread_used['spawned'] = True
        def start(self): pass
    monkeypatch.setattr(agent.threading, 'Thread', FakeThread)
    monkeypatch.setattr(agent.action_handler, 'execute', lambda d: {'status': 'success', 'stdout': '', 'stderr': '', 'exitCode': 0})
    emitted = {}
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data: emitted.update({'ev': ev, 'data': data}))

    agent.on_remote_action({'actionId': 'a2', 'type': 'disk_usage', 'payload': {}})

    assert thread_used['spawned'] is False
    assert emitted['data']['actionId'] == 'a2'


def test_config_update_applies_both_thresholds_and_server_profile(monkeypatch):
    agent = _load_agent(monkeypatch)
    calls = {}
    monkeypatch.setattr(agent.security_monitor, 'update_thresholds',
                        lambda t: calls.update({'thresholds': t}))
    monkeypatch.setattr(agent.server_health_monitor, 'update_profile',
                        lambda p: calls.update({'profile': p}))

    profile = {'isServer': True, 'watchedServices': ['W3SVC']}
    agent.on_config_update({'thresholds': {'cpu': 90}, 'serverProfile': profile})

    assert calls.get('thresholds') == {'cpu': 90}
    assert calls.get('profile') == profile


def test_config_update_thresholds_failure_still_applies_server_profile(monkeypatch):
    # Regression: a failure applying thresholds must not skip the serverProfile
    # branch — otherwise isServer stays False and the server-health loop is inert.
    agent = _load_agent(monkeypatch)
    calls = {}
    def boom(_):
        raise RuntimeError('threshold parse failed')
    monkeypatch.setattr(agent.security_monitor, 'update_thresholds', boom)
    monkeypatch.setattr(agent.server_health_monitor, 'update_profile',
                        lambda p: calls.update({'profile': p}))

    profile = {'isServer': True}
    # must not raise, and must still apply the profile
    agent.on_config_update({'thresholds': {'cpu': 90}, 'serverProfile': profile})

    assert calls.get('profile') == profile


def test_config_update_clears_server_mode_on_null_profile(monkeypatch):
    agent = _load_agent(monkeypatch)
    calls = {}
    monkeypatch.setattr(agent.server_health_monitor, 'update_profile',
                        lambda p: calls.update({'profile': p}))

    agent.on_config_update({'serverProfile': None})

    assert calls.get('profile') == {'isServer': False}


def test_config_update_applies_backup_profile_and_creds(monkeypatch):
    agent = _load_agent(monkeypatch)
    calls = {}
    monkeypatch.setattr(agent.backup_agent, 'configure', lambda p, c: calls.update({'p': p, 'c': c}))
    profile = {'enabled': True, 'level': 'data', 'paths': ['C:/x'], 'schedule': 'daily', 'retention': {'daily': 30, 'weekly': 12, 'monthly': 12}, 'repoId': 'cl-1'}
    creds = {'repoUrl': 's3:r2/cl-1', 'resticPassword': 'pw', 'r2KeyId': 'k', 'r2Secret': 's'}
    agent.on_config_update({'backupProfile': profile, 'backupCredentials': creds})
    assert calls['p'] == profile
    assert calls['c'] == creds


def test_config_update_backup_profile_failure_isolated(monkeypatch):
    # a throwing backup branch must not crash on_config_update
    agent = _load_agent(monkeypatch)
    def boom(p, c): raise RuntimeError('x')
    monkeypatch.setattr(agent.backup_agent, 'configure', boom)
    # should not raise
    agent.on_config_update({'backupProfile': {'enabled': True}})


def test_config_update_credentials_only_calls_set_credentials(monkeypatch):
    agent = _load_agent(monkeypatch)
    calls = {}
    monkeypatch.setattr(agent.backup_agent, 'set_credentials', lambda c: calls.update({'c': c}))
    creds = {'repoUrl': 'r', 'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'}
    agent.on_config_update({'backupCredentials': creds})
    assert calls['c'] == creds


def test_config_update_applies_ransomware_profile(monkeypatch):
    agent = _load_agent(monkeypatch)
    calls = {}
    monkeypatch.setattr(agent.ransomware_monitor, 'update_profile', lambda p: calls.update({'p': p}))
    prof = {'enabled': False, 'paths': ['C:/x'], 'threshold': 30}
    agent.on_config_update({'ransomwareProfile': prof})
    assert calls['p'] == prof


def test_config_update_ransomware_failure_isolated(monkeypatch):
    agent = _load_agent(monkeypatch)
    def boom(p): raise RuntimeError('x')
    monkeypatch.setattr(agent.ransomware_monitor, 'update_profile', boom)
    agent.on_config_update({'ransomwareProfile': {'enabled': True}})  # must not raise


def test_config_update_applies_autoir_profile(monkeypatch):
    import containment
    agent = _load_agent(monkeypatch)
    containment.reset_state()
    agent.on_config_update({'autoIRProfile': {'enabled': True}})
    assert containment.enabled() is True


def test_config_update_autoir_failure_isolated(monkeypatch):
    import containment
    agent = _load_agent(monkeypatch)
    def boom(p): raise RuntimeError('x')
    monkeypatch.setattr(agent.containment, 'update_profile', boom)
    agent.on_config_update({'autoIRProfile': {'enabled': True}})  # must not raise


def test_handler_exception_still_emits_failure_result(monkeypatch):
    agent = _load_agent(monkeypatch)
    def boom(_):
        raise RuntimeError('kaboom')
    monkeypatch.setattr(agent.action_handler, 'execute', boom)
    emitted = {}
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data: emitted.update({'ev': ev, 'data': data}))

    # run the dispatcher directly (sync path) — must not raise, must emit a failure
    agent._dispatch_and_emit({'actionId': 'a9', 'type': 'update_app', 'payload': {'app': 'x'}})

    assert emitted['ev'] == 'action_result'
    assert emitted['data']['actionId'] == 'a9'
    assert emitted['data']['type'] == 'update_app'
    assert emitted['data']['status'] == 'error'
    assert 'kaboom' in (emitted['data'].get('stderr') or '')
