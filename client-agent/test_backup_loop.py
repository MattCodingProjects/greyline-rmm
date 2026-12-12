import sys, importlib


def _load_agent(monkeypatch):
    monkeypatch.setenv('SERVER_URL', 'http://127.0.0.1:3001')
    monkeypatch.setenv('AGENT_KEY', 'k')
    monkeypatch.setenv('CLIENT_ID', 'c-test')
    for m in list(sys.modules):
        if m in ('agent', 'config'):
            del sys.modules[m]
    return importlib.import_module('agent')


def test_backup_loop_emits_result_when_enabled(monkeypatch):
    agent = _load_agent(monkeypatch)
    # _connected.wait() returns immediately
    monkeypatch.setattr(agent._connected, 'wait', lambda *a, **k: True)
    # an enabled profile present on the engine
    monkeypatch.setattr(agent.backup_agent, '_profile', {'enabled': True}, raising=False)
    # No prior successful backup -> due now. MUST be stubbed: the real helper
    # reads .backup_last_success.json next to the repo pin, so without this the
    # test passes or fails depending on whether that file happens to exist in
    # the working tree of the machine running it.
    monkeypatch.setattr(agent.backup_agent, 'load_last_backup_success', lambda: None)
    monkeypatch.setattr(agent.backup_agent, 'record_backup_success', lambda when: None)
    monkeypatch.setattr(agent.backup_agent, 'run_backup', lambda: {'status': 'ok', 'kind': 'backup', 'snapshotId': 'a1'})
    emitted = {}
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data: emitted.update({'ev': ev, 'data': data}))
    # first call (stagger sleep) is a no-op; second call (end-of-iteration sleep) breaks the loop
    sleeps = iter([None])
    def fake_sleep(_):
        try:
            next(sleeps)
        except StopIteration:
            raise SystemExit
    monkeypatch.setattr(agent.time, 'sleep', fake_sleep)
    try:
        agent.backup_loop()
    except SystemExit:
        pass
    assert emitted.get('ev') == 'backup_result'
    assert emitted['data']['status'] == 'ok'


def test_backup_loop_skips_emit_when_disabled(monkeypatch):
    agent = _load_agent(monkeypatch)
    monkeypatch.setattr(agent._connected, 'wait', lambda *a, **k: True)
    # disabled profile
    monkeypatch.setattr(agent.backup_agent, '_profile', {'enabled': False}, raising=False)
    monkeypatch.setattr(agent.backup_agent, 'run_backup', lambda: (_ for _ in ()).throw(AssertionError('should not be called')))
    emitted = {}
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data: emitted.update({'ev': ev, 'data': data}))
    sleeps = iter([None])
    def fake_sleep(_):
        try:
            next(sleeps)
        except StopIteration:
            raise SystemExit
    monkeypatch.setattr(agent.time, 'sleep', fake_sleep)
    try:
        agent.backup_loop()
    except SystemExit:
        pass
    assert emitted == {}


def test_backup_loop_skips_emit_when_no_profile(monkeypatch):
    agent = _load_agent(monkeypatch)
    monkeypatch.setattr(agent._connected, 'wait', lambda *a, **k: True)
    # no profile configured
    monkeypatch.setattr(agent.backup_agent, '_profile', None, raising=False)
    emitted = {}
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data: emitted.update({'ev': ev, 'data': data}))
    sleeps = iter([None])
    def fake_sleep(_):
        try:
            next(sleeps)
        except StopIteration:
            raise SystemExit
    monkeypatch.setattr(agent.time, 'sleep', fake_sleep)
    try:
        agent.backup_loop()
    except SystemExit:
        pass
    assert emitted == {}


def test_backup_loop_skips_backup_when_not_due(monkeypatch):
    """F7 wiring: cadence is measured from the last SUCCESSFUL backup, so a
    restart mid-interval must NOT trigger a fresh backup.

    The pure helpers (backup_due/seconds_until_due) are covered in
    test_backup_schedule.py; nothing covered backup_loop's use of them, which
    is where an agent restart could silently take an unwanted snapshot.
    """
    agent = _load_agent(monkeypatch)
    monkeypatch.setattr(agent._connected, 'wait', lambda *a, **k: True)
    monkeypatch.setattr(agent.backup_agent, '_profile', {'enabled': True}, raising=False)
    # A successful backup just happened -> not due for another interval.
    monkeypatch.setattr(agent.backup_agent, 'load_last_backup_success', lambda: 1_000_000.0)
    monkeypatch.setattr(agent.time, 'time', lambda: 1_000_010.0)  # 10s later
    monkeypatch.setattr(agent.backup_agent, 'run_backup',
                        lambda: (_ for _ in ()).throw(AssertionError('backup ran while not due')))
    emitted = {}
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data: emitted.update({'ev': ev, 'data': data}))
    napped = []
    sleeps = iter([None])

    def fake_sleep(secs):
        napped.append(secs)
        try:
            next(sleeps)
        except StopIteration:
            raise SystemExit

    monkeypatch.setattr(agent.time, 'sleep', fake_sleep)
    try:
        agent.backup_loop()
    except SystemExit:
        pass
    assert emitted == {}                      # nothing backed up, nothing emitted
    # and it waits out the REMAINDER, not a whole fresh interval
    assert napped[-1] < agent.config.BACKUP_INTERVAL
