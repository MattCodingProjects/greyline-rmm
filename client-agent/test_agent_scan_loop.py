"""Tests for agent-hosted scanning wiring in agent.py: _scan_cycle (the
per-iteration body of scan_loop), the scan_now handler, and the scanProfile
branch of on_config_update.

The single most important property under test: when config.scan_profile is
the disabled default, _scan_cycle() must call NEITHER scan_agent.run_scoped_scan
NOR sio.emit — a freshly-deployed agent scans nothing.

agent.py imports scan_agent lazily (inside _scan_cycle / on_scan_now's _run,
NOT at module top level) so that a missing python-nmap can't take the whole
agent down -- see agent.py's comment above its import block. Because of that,
tests patch attributes on the real `scan_agent` module object (imported here,
directly) rather than on `agent.scan_agent` -- agent.py no longer binds that
name at module scope. agent's lazy `import scan_agent` calls resolve through
sys.modules to this same cached module object, so patches made here are still
visible inside agent.py's functions.
"""
import sys, importlib
import scan_agent


def _load_agent(monkeypatch):
    monkeypatch.setenv('SERVER_URL', 'http://127.0.0.1:3001')
    monkeypatch.setenv('AGENT_KEY', 'k')
    monkeypatch.setenv('CLIENT_ID', 'c-test')
    for m in list(sys.modules):
        if m in ('agent', 'config'):
            del sys.modules[m]
    return importlib.import_module('agent')


def _disabled_profile():
    return {'enabled': False, 'approvedRanges': [], 'schedule': {'cadence': 'off', 'hour': 2}, 'intensity': 'light'}


def _enabled_no_scope_profile():
    return {'enabled': True, 'approvedRanges': [], 'schedule': {'cadence': 'daily', 'hour': 2}, 'intensity': 'light'}


def _enabled_scoped_profile(cadence='daily'):
    return {'enabled': True, 'approvedRanges': ['192.168.120.0/24'], 'schedule': {'cadence': cadence, 'hour': 2}, 'intensity': 'light'}


# ---------------------------------------------------------------------------
# Dormancy: the load-bearing safety property
# ---------------------------------------------------------------------------

def test_scan_cycle_dormant_when_disabled(monkeypatch):
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _disabled_profile()

    def boom(*a, **k):
        raise AssertionError('run_scoped_scan must not be called when disabled')
    monkeypatch.setattr(scan_agent, 'run_scoped_scan', boom)
    monkeypatch.setattr(scan_agent, 'discover_subnets', lambda: (_ for _ in ()).throw(AssertionError('discover_subnets must not be called when disabled')))

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    agent._scan_cycle()

    assert emitted == []


# ---------------------------------------------------------------------------
# Enabled + no scope: emit scan_discovery once, never scan
# ---------------------------------------------------------------------------

def test_scan_cycle_emits_discovery_when_enabled_no_scope(monkeypatch):
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _enabled_no_scope_profile()

    monkeypatch.setattr(scan_agent, 'run_scoped_scan', lambda *a, **k: (_ for _ in ()).throw(AssertionError('must not scan with no scope')))
    subnets = [{'cidr': '10.0.0.0/24', 'ifaceName': 'eth0', 'ifaceDesc': 'eth0', 'ipCount': 256}]
    monkeypatch.setattr(scan_agent, 'discover_subnets', lambda: subnets)

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    agent._scan_cycle()

    assert len(emitted) == 1
    ev, data = emitted[0]
    assert ev == 'scan_discovery'
    assert data['clientId'] == agent.config.CLIENT_ID
    assert data['subnets'] == subnets


def test_scan_cycle_discovery_not_spammed_every_cycle(monkeypatch):
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _enabled_no_scope_profile()
    monkeypatch.setattr(scan_agent, 'discover_subnets', lambda: [])

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    agent._scan_cycle()
    agent._scan_cycle()
    agent._scan_cycle()

    discovery_emits = [e for e in emitted if e[0] == 'scan_discovery']
    assert len(discovery_emits) == 1


def test_scan_cycle_reannounces_discovery_after_scope_clears(monkeypatch):
    """A scope that goes empty -> approved -> empty again (network change, or
    an operator revoking approval) must re-announce discovery rather than
    staying silent forever behind the once-guard, which only ever needs to
    suppress repeats while scope stays continuously empty."""
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _enabled_no_scope_profile()
    subnets = [{'cidr': '10.0.0.0/24', 'ifaceName': 'eth0', 'ifaceDesc': 'eth0', 'ipCount': 256}]
    monkeypatch.setattr(scan_agent, 'discover_subnets', lambda: subnets)
    monkeypatch.setattr(scan_agent, 'run_scoped_scan', lambda target, *a, **k: {'status': 'ok', 'payload': {'hosts': []}, 'target': target})
    monkeypatch.setattr(scan_agent, 'build_scan_result', lambda payload, scan_id=None: [{'seq': 0, 'total': 1, 'gz': 'x'}])

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    agent._scan_cycle()  # empty scope -> discovery #1, guard latches True
    agent.config.scan_profile = _enabled_scoped_profile(cadence='off')  # scope approved
    agent._scan_cycle()  # non-empty scope -> guard resets to False, no discovery emit
    agent.config.scan_profile = _enabled_no_scope_profile()
    agent._scan_cycle()  # empty scope again -> discovery #2

    discovery_emits = [e for e in emitted if e[0] == 'scan_discovery']
    assert len(discovery_emits) == 2


# ---------------------------------------------------------------------------
# Enabled + scoped: run the scan, honoring cadence == 'off'
# ---------------------------------------------------------------------------

def test_scan_cycle_skips_when_cadence_off(monkeypatch):
    agent = _load_agent(monkeypatch)
    prof = _enabled_scoped_profile(cadence='off')
    agent.config.scan_profile = prof

    monkeypatch.setattr(scan_agent, 'run_scoped_scan', lambda *a, **k: (_ for _ in ()).throw(AssertionError('cadence off must not scan')))
    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    agent._scan_cycle()

    assert emitted == []


def test_scan_cycle_runs_scoped_scan_when_enabled_and_scoped(monkeypatch):
    agent = _load_agent(monkeypatch)
    prof = _enabled_scoped_profile()
    agent.config.scan_profile = prof

    calls = {}
    def fake_run_scoped_scan(target, profile, client_id, client_name):
        calls['args'] = (target, profile, client_id, client_name)
        return {'status': 'ok', 'payload': {'hosts': []}, 'target': target}
    monkeypatch.setattr(scan_agent, 'run_scoped_scan', fake_run_scoped_scan)
    monkeypatch.setattr(scan_agent, 'build_scan_result', lambda payload, scan_id=None: [{'seq': 0, 'total': 1, 'gz': 'x'}])

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    agent._scan_cycle()

    assert calls['args'] == ('192.168.120.0/24', prof, agent.config.CLIENT_ID, agent.config.CLIENT_NAME)
    assert emitted == [('scan_result', {'seq': 0, 'total': 1, 'gz': 'x'})]


def test_scheduled_scan_due_enforces_cadence_period(monkeypatch):
    # M14: a 'weekly' cadence must not fire again until a full 7 days elapse,
    # rather than on every 24h scan_loop wake (7x too often).
    agent = _load_agent(monkeypatch)
    DAY = 24 * 60 * 60
    now = 1_000_000_000
    weekly = {'cadence': 'weekly', 'hour': 2}
    # never run before -> due
    assert agent._scheduled_scan_due(weekly, now, 0.0, DAY) is True
    # ran yesterday -> NOT due (period is 7 days)
    assert agent._scheduled_scan_due(weekly, now, now - DAY, DAY) is False
    # ran 8 days ago -> due again
    assert agent._scheduled_scan_due(weekly, now, now - 8 * DAY, DAY) is True
    # cadence off is never due
    assert agent._scheduled_scan_due({'cadence': 'off', 'hour': 2}, now, 0.0, DAY) is False


def test_scheduled_scan_due_honors_hour_only_when_poll_is_subdaily(monkeypatch):
    # M14: with a sub-daily poll interval the configured off-hours `hour` is
    # enforced; with a daily+ poll it is unreachable, so we run when due.
    import time as _t
    agent = _load_agent(monkeypatch)
    HOUR = 60 * 60
    DAY = 24 * HOUR
    now = 1_000_000_000
    this_hour = _t.localtime(now).tm_hour
    daily_here = {'cadence': 'daily', 'hour': this_hour}
    daily_elsewhere = {'cadence': 'daily', 'hour': (this_hour + 5) % 24}
    # sub-daily poll: only the matching hour is due
    assert agent._scheduled_scan_due(daily_here, now, 0.0, HOUR) is True
    assert agent._scheduled_scan_due(daily_elsewhere, now, 0.0, HOUR) is False
    # daily+ poll: hour is not enforced (can't be hit), so it's due regardless
    assert agent._scheduled_scan_due(daily_elsewhere, now, 0.0, DAY) is True


def test_scan_cycle_respects_cadence_period_across_calls(monkeypatch):
    # Integration: two _scan_cycle() calls in a row (default daily poll) must not
    # both scan — the second is inside the cadence period.
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _enabled_scoped_profile(cadence='daily')
    calls = {'n': 0}
    monkeypatch.setattr(scan_agent, 'run_scoped_scan', lambda *a, **k: (calls.__setitem__('n', calls['n'] + 1), {'status': 'ok', 'payload': {'hosts': []}, 'target': a[0]})[1])
    monkeypatch.setattr(scan_agent, 'build_scan_result', lambda payload, scan_id=None: [{'seq': 0, 'total': 1, 'gz': 'x'}])
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: None)
    agent._scan_cycle()
    agent._scan_cycle()
    assert calls['n'] == 1  # second call is within the daily cadence period


def test_scan_cycle_logs_and_continues_when_scan_errors(monkeypatch):
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _enabled_scoped_profile()
    monkeypatch.setattr(scan_agent, 'run_scoped_scan', lambda *a, **k: {'status': 'error', 'detail': 'out of scope', 'target': 'x'})

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    # must not raise, and the operator must see the failure (spec §5: "last
    # scan failed: <reason>") instead of it only being logged locally.
    agent._scan_cycle()

    assert emitted == [('scan_result', {'status': 'error', 'detail': 'out of scope', 'target': 'x'})]


def test_scan_cycle_isolates_per_range_failures(monkeypatch):
    """A build/emit failure for one approved range must not abort the loop
    and skip the remaining ranges (matches the scan_discovery emit's existing
    local try/except)."""
    agent = _load_agent(monkeypatch)
    prof = _enabled_scoped_profile()
    prof['approvedRanges'] = ['192.168.120.0/24', '192.168.121.0/24']
    agent.config.scan_profile = prof

    calls = []

    def fake_run_scoped_scan(target, profile, client_id, client_name):
        calls.append(target)
        return {'status': 'ok', 'payload': {'hosts': []}, 'target': target}
    monkeypatch.setattr(scan_agent, 'run_scoped_scan', fake_run_scoped_scan)

    def fake_build_scan_result(payload, scan_id=None):
        # Every call raises, so both ranges will hit this -- what's under
        # test is that the SECOND range still gets its run_scoped_scan call
        # even though the FIRST range's build_scan_result blew up.
        raise RuntimeError('build_scan_result exploded')
    monkeypatch.setattr(scan_agent, 'build_scan_result', fake_build_scan_result)

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    # must not raise, and BOTH ranges must have been attempted despite the
    # first one's build_scan_result raising
    agent._scan_cycle()

    assert calls == ['192.168.120.0/24', '192.168.121.0/24']
    assert emitted == []


# ---------------------------------------------------------------------------
# Missing scan deps (e.g. python-nmap not installed): scanning degrades to a
# no-op instead of crashing the agent. agent.py imports scan_agent lazily
# specifically so this failure mode can't take the whole process down.
# ---------------------------------------------------------------------------

def test_scan_cycle_tolerates_scan_agent_unimportable(monkeypatch):
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _enabled_scoped_profile()

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    # A None entry in sys.modules makes `import scan_agent` raise ImportError,
    # simulating scan_agent (or its scan_engine -> python-nmap dependency)
    # being unimportable, without needing to actually uninstall python-nmap.
    monkeypatch.setitem(sys.modules, 'scan_agent', None)

    # must not raise, and no scan/emit may happen
    agent._scan_cycle()

    assert emitted == []


# ---------------------------------------------------------------------------
# scan_now: on-demand immediate scan, threaded like remote_action
# ---------------------------------------------------------------------------

def test_scan_now_triggers_scoped_scan(monkeypatch):
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _enabled_scoped_profile()
    captured = {}
    class FakeThread:
        def __init__(self, target=None, args=(), daemon=None, name=None):
            captured['target'] = target
        def start(self):
            captured['target']()
    monkeypatch.setattr(agent.threading, 'Thread', FakeThread)

    calls = {}
    def fake_run_scoped_scan(target, profile, client_id, client_name):
        calls['target'] = target
        return {'status': 'ok', 'payload': {'hosts': []}, 'target': target}
    monkeypatch.setattr(scan_agent, 'run_scoped_scan', fake_run_scoped_scan)
    chunk = {'seq': 0, 'total': 1, 'gz': 'y'}
    monkeypatch.setattr(scan_agent, 'build_scan_result', lambda payload, scan_id=None: [chunk])

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    agent.on_scan_now({'target': '192.168.120.0/24'})

    assert calls['target'] == '192.168.120.0/24'
    assert ('scan_result', chunk) in emitted


def test_scan_now_never_raises(monkeypatch):
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _enabled_scoped_profile()
    captured = {}
    class FakeThread:
        def __init__(self, target=None, args=(), daemon=None, name=None):
            captured['target'] = target
        def start(self):
            captured['target']()
    monkeypatch.setattr(agent.threading, 'Thread', FakeThread)

    def boom(*a, **k):
        raise RuntimeError('engine exploded')
    monkeypatch.setattr(scan_agent, 'run_scoped_scan', boom)

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    # must not raise/propagate
    agent.on_scan_now({'target': '192.168.120.0/24'})

    assert emitted == []


def test_scan_now_noop_without_target(monkeypatch):
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _enabled_scoped_profile()
    captured = {}
    class FakeThread:
        def __init__(self, target=None, args=(), daemon=None, name=None):
            captured['target'] = target
        def start(self):
            captured['target']()
    monkeypatch.setattr(agent.threading, 'Thread', FakeThread)
    monkeypatch.setattr(scan_agent, 'run_scoped_scan', lambda *a, **k: (_ for _ in ()).throw(AssertionError('must not scan without a target')))

    agent.on_scan_now({})
    agent.on_scan_now(None)


# ---------------------------------------------------------------------------
# scan_now: `enabled` is the master switch (spec §3.5) and gates ALL
# scanning, including on-demand. Belt-and-suspenders with the server-side
# 409 gate in scanning.js -- a stale/racing in-memory profile on this agent
# must not scan either.
# ---------------------------------------------------------------------------

def test_scan_now_noop_when_disabled(monkeypatch):
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _disabled_profile()
    captured = {}
    class FakeThread:
        def __init__(self, target=None, args=(), daemon=None, name=None):
            captured['target'] = target
        def start(self):
            captured['target']()
    monkeypatch.setattr(agent.threading, 'Thread', FakeThread)
    monkeypatch.setattr(scan_agent, 'run_scoped_scan', lambda *a, **k: (_ for _ in ()).throw(AssertionError('must not scan when the master switch is off')))

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    agent.on_scan_now({'target': '192.168.120.0/24'})

    assert emitted == []


def test_scan_now_emits_error_scan_result_on_refusal(monkeypatch):
    agent = _load_agent(monkeypatch)
    agent.config.scan_profile = _enabled_scoped_profile()
    captured = {}
    class FakeThread:
        def __init__(self, target=None, args=(), daemon=None, name=None):
            captured['target'] = target
        def start(self):
            captured['target']()
    monkeypatch.setattr(agent.threading, 'Thread', FakeThread)
    monkeypatch.setattr(
        scan_agent, 'run_scoped_scan',
        lambda *a, **k: {'status': 'error', 'detail': 'target out of approved scope', 'target': '10.0.0.0/24'},
    )

    emitted = []
    monkeypatch.setattr(agent.sio, 'emit', lambda ev, data=None: emitted.append((ev, data)))

    agent.on_scan_now({'target': '10.0.0.0/24'})

    assert emitted == [('scan_result', {'status': 'error', 'detail': 'target out of approved scope', 'target': '10.0.0.0/24'})]


# ---------------------------------------------------------------------------
# on_config_update: scanProfile branch mirrors backupProfile's isolation
# ---------------------------------------------------------------------------

def test_config_update_applies_scan_profile(monkeypatch):
    agent = _load_agent(monkeypatch)
    profile = {'enabled': True, 'approvedRanges': ['10.0.0.0/24'], 'schedule': {'cadence': 'daily', 'hour': 3}, 'intensity': 'standard'}
    agent.on_config_update({'scanProfile': profile})
    assert agent.config.scan_profile == profile


def test_config_update_scan_profile_absent_key_leaves_profile_unchanged(monkeypatch):
    agent = _load_agent(monkeypatch)
    original = dict(agent.config.scan_profile)
    agent.on_config_update({'thresholds': {}})
    assert agent.config.scan_profile == original


def test_config_update_scan_profile_null_falls_back_to_existing(monkeypatch):
    agent = _load_agent(monkeypatch)
    original = dict(agent.config.scan_profile)
    agent.on_config_update({'scanProfile': None})
    assert agent.config.scan_profile == original
