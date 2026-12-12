import sys, importlib


def _load_agent(monkeypatch):
    monkeypatch.setenv('SERVER_URL', 'http://127.0.0.1:3001')
    monkeypatch.setenv('AGENT_KEY', 'k')
    monkeypatch.setenv('CLIENT_ID', 'c-test')
    for m in list(sys.modules):
        if m in ('agent', 'config'):
            del sys.modules[m]
    return importlib.import_module('agent')


def test_ransomware_loop_emits_each_signal(monkeypatch):
    agent = _load_agent(monkeypatch)
    monkeypatch.setattr(agent._connected, 'wait', lambda *a, **k: True)
    monkeypatch.setattr(agent.ransomware_monitor, 'scan',
                        lambda: [{'severity': 'CRITICAL', 'kind': 'ransomware_canary', 'title': 't', 'status': 'firing'}])
    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data: emitted.append((ev, data)))
    sleeps = iter([None])
    def fake_sleep(_):
        try:
            next(sleeps)
        except StopIteration:
            raise SystemExit
    monkeypatch.setattr(agent.time, 'sleep', fake_sleep)
    try:
        agent.ransomware_loop()
    except SystemExit:
        pass
    assert ('threat_alert', {'severity': 'CRITICAL', 'kind': 'ransomware_canary', 'title': 't', 'status': 'firing'}) in emitted
