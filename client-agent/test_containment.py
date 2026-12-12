# client-agent/test_containment.py
import json
import containment


def _mock_run(monkeypatch, calls):
    def fake(argv, timeout=55, env=None):
        calls.append(argv)
        return {'status': 'success', 'stdout': '', 'stderr': '', 'exitCode': 0}
    monkeypatch.setattr(containment, '_run', fake)


def test_isolate_host_blocks_all_and_allowlists_monitor(monkeypatch, tmp_path):
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_STATE_PATH', str(tmp_path / 'state.json'))
    monkeypatch.setattr(containment, '_resolve_ips', lambda host: ['203.0.113.5'])
    calls = []
    _mock_run(monkeypatch, calls)

    res = containment.isolate_host({'allowHosts': ['monitor.example.com']})

    assert res['status'] == 'success'
    flat = ' '.join(' '.join(c) for c in calls)
    assert 'blockinbound,blockoutbound' in flat            # default-deny set
    assert '203.0.113.5' in flat                            # monitor IP allowlisted
    assert 'remoteport=53' in flat                          # DNS allow rule present
    assert any('Greyline-AutoIR' in ' '.join(c) for c in calls)  # named allow rule
    with open(containment._STATE_PATH) as fh:
        state = json.load(fh)
    assert state['isolated'] is True


def test_isolate_host_errors_on_non_windows(monkeypatch):
    monkeypatch.setattr(containment, '_IS_WINDOWS', False)
    res = containment.isolate_host({})
    assert res['status'] == 'error'
    assert 'windows' in res['stderr'].lower()


def test_isolate_host_aborts_when_no_ips_resolve(monkeypatch):
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_resolve_ips', lambda host: [])
    calls = []
    _mock_run(monkeypatch, calls)

    res = containment.isolate_host({'allowHosts': ['unresolvable.example.invalid']})

    assert res['status'] == 'error'
    assert 'stranding' in res['stderr']
    # default-deny must NOT have been issued — no blockinbound,blockoutbound call
    flat = ' '.join(' '.join(c) for c in calls)
    assert 'blockinbound,blockoutbound' not in flat


def _mock_run_fail_on(monkeypatch, calls, fail_substr):
    """_run that fails (exitCode 1) only on argv containing fail_substr."""
    def fake(argv, timeout=55, env=None):
        calls.append(argv)
        ok = fail_substr not in ' '.join(argv)
        return {'status': 'success' if ok else 'error', 'stdout': '',
                'stderr': '' if ok else 'rule add failed', 'exitCode': 0 if ok else 1}
    monkeypatch.setattr(containment, '_run', fake)


def test_isolate_host_rolls_back_when_allow_rule_fails(monkeypatch, tmp_path):
    # Default-deny applies, but the management 443 allow rule fails. The host must
    # NOT be left default-deny-without-a-management-path AND recorded as isolated —
    # isolate_host must roll back and refuse to claim isolation.
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_STATE_PATH', str(tmp_path / 'state.json'))
    monkeypatch.setattr(containment, '_resolve_ips', lambda host: ['203.0.113.5'])
    calls = []
    _mock_run_fail_on(monkeypatch, calls, 'remoteip=203.0.113.5')

    res = containment.isolate_host({'allowHosts': ['monitor.example.com']})

    assert res['status'] == 'error'
    assert 'strand' in res['stderr'].lower() or 'roll' in res['stderr'].lower()
    # The gate is_isolated() relies on this — it must reflect reality, not the attempt.
    with open(containment._STATE_PATH) as fh:
        state = json.load(fh)
    assert state.get('isolated') is False
    # Rollback restored connectivity and cleaned up the partial rules.
    flat = ' '.join(' '.join(c) for c in calls)
    assert 'allowinbound,allowoutbound' in flat   # default policy restored
    assert 'delete' in flat                         # partial allow rules removed


def test_isolate_host_does_not_mark_isolated_on_partial_failure(monkeypatch, tmp_path):
    # Even the DNS allow rule failing must prevent an isolated:True record.
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_STATE_PATH', str(tmp_path / 'state.json'))
    monkeypatch.setattr(containment, '_resolve_ips', lambda host: ['203.0.113.5'])
    calls = []
    _mock_run_fail_on(monkeypatch, calls, 'remoteport=53')

    res = containment.isolate_host({'allowHosts': ['monitor.example.com']})

    assert res['status'] == 'error'
    assert containment.is_isolated() is False


def test_release_host_restores_policy_and_deletes_rules(monkeypatch, tmp_path):
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_STATE_PATH', str(tmp_path / 'state.json'))
    import json as _j
    with open(containment._STATE_PATH, 'w') as fh:
        _j.dump({'isolated': True, 'rules': ['Greyline-AutoIR-Allow-DNS', 'Greyline-AutoIR-Allow-203.0.113.5']}, fh)
    calls = []
    _mock_run(monkeypatch, calls)

    res = containment.release_host({})

    assert res['status'] == 'success'
    flat = ' '.join(' '.join(c) for c in calls)
    assert 'allowinbound,allowoutbound' in flat
    assert 'delete' in flat and 'Greyline-AutoIR-Allow-203.0.113.5' in flat
    assert 'Greyline-AutoIR-Allow-DNS' in flat   # both rules deleted
    with open(containment._STATE_PATH) as fh:
        state = _j.load(fh)
    assert state['isolated'] is False
    assert state['rules'] == []


def test_release_host_idempotent_without_state(monkeypatch, tmp_path):
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_STATE_PATH', str(tmp_path / 'none.json'))
    calls = []
    _mock_run(monkeypatch, calls)

    res = containment.release_host({})

    assert res['status'] == 'success'
    # policy-restore must still be issued even with no prior state
    assert 'allowinbound,allowoutbound' in ' '.join(' '.join(c) for c in calls)


def test_kill_encryptor_kills_explicit_pids(monkeypatch):
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    calls = []
    _mock_run(monkeypatch, calls)
    res = containment.kill_encryptor({'pids': [4321]})
    assert res['status'] == 'success'
    assert any('4321' in ' '.join(c) for c in calls)
    assert any('/T' in c for c in calls)  # tree kill on Windows


def test_kill_encryptor_heuristic_targets_high_writers(monkeypatch):
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_SAMPLE_SECONDS', 0)
    # two samples per pid: (pid, name, write_bytes)
    samples = iter([
        [(10, 'evil.exe', 0), (20, 'System', 0)],
        [(10, 'evil.exe', 50_000_000), (20, 'System', 50_000_000)],
    ])
    monkeypatch.setattr(containment, '_psutil_processes', lambda: next(samples))
    calls = []
    _mock_run(monkeypatch, calls)
    res = containment.kill_encryptor({})
    flat = ' '.join(' '.join(str(x) for x in c) for c in calls)
    assert '10' in flat   # pid 10 (evil.exe) killed
    assert '20' not in flat  # pid 20 (System) safelisted — must NOT appear in kill argv
    assert res['status'] == 'success'


def test_kill_encryptor_heuristic_below_threshold_kills_nothing(monkeypatch):
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    # _SAMPLE_SECONDS=10 → rate_per=10; delta=1000 → 100 B/s < 5_000_000 threshold
    monkeypatch.setattr(containment, '_SAMPLE_SECONDS', 10)
    samples = iter([
        [(99, 'lowwriter.exe', 0)],
        [(99, 'lowwriter.exe', 1000)],
    ])
    monkeypatch.setattr(containment, '_psutil_processes', lambda: next(samples))
    monkeypatch.setattr(containment.time, 'sleep', lambda *_a, **_k: None)
    calls = []
    _mock_run(monkeypatch, calls)
    res = containment.kill_encryptor({})
    assert calls == []  # nothing killed
    assert res['status'] == 'success'


def test_kill_safelist_protects_interpreters_only_in_dev(monkeypatch):
    monkeypatch.setattr(containment, '_is_frozen', lambda: False)
    sl = containment._kill_safelist()
    assert 'python.exe' in sl and 'python3' in sl        # dev agent runs as python
    assert 'greylineagent.exe' in sl and 'svchost.exe' in sl


def test_kill_safelist_drops_interpreters_when_frozen(monkeypatch):
    # In a frozen/prod build the agent is greylineagent(.exe), not python — so a
    # python-based encryptor must stay killable.
    monkeypatch.setattr(containment, '_is_frozen', lambda: True)
    sl = containment._kill_safelist()
    assert 'python.exe' not in sl and 'python3' not in sl
    assert 'greylineagent.exe' in sl and 'svchost.exe' in sl   # agent + OS still protected


def test_kill_heuristic_targets_python_encryptor_when_frozen(monkeypatch):
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_is_frozen', lambda: True)
    monkeypatch.setattr(containment, '_SAMPLE_SECONDS', 0)
    samples = iter([
        [(10, 'python.exe', 0), (20, 'greylineagent.exe', 0)],
        [(10, 'python.exe', 50_000_000), (20, 'greylineagent.exe', 50_000_000)],
    ])
    monkeypatch.setattr(containment, '_psutil_processes', lambda: next(samples))
    calls = []
    _mock_run(monkeypatch, calls)
    res = containment.kill_encryptor({})
    flat = ' '.join(' '.join(str(x) for x in c) for c in calls)
    assert '10' in flat          # python.exe encryptor killed (frozen → not safelisted)
    assert '20' not in flat      # greylineagent.exe never killed
    assert res['status'] == 'success'


def test_execute_routes_all_containment_types():
    import action_handler
    for t in ('isolate_host', 'release_host', 'kill_encryptor'):
        res = action_handler.execute({'type': t, 'payload': {}})
        assert 'unsupported action' not in (res.get('stderr') or ''), f'{t} not routed'


# --- autoIRProfile state tests ---

def test_autoir_default_off():
    containment.reset_state()
    assert containment.enabled() is False


def test_autoir_update_profile_enables(monkeypatch):
    containment.reset_state()
    containment.update_profile({'enabled': True, 'killEncryptor': False})
    assert containment.enabled() is True
    assert containment.kill_enabled() is False
    containment.update_profile(None)  # clearing disables
    assert containment.enabled() is False


def test_autoir_kill_enabled_default_true():
    containment.reset_state()
    assert containment.kill_enabled() is True


def test_autoir_update_profile_none_resets_to_defaults():
    containment.reset_state()
    containment.update_profile({'enabled': True, 'killEncryptor': False})
    containment.update_profile(None)
    assert containment.enabled() is False
    assert containment.kill_enabled() is True


def test_autoir_update_profile_non_dict_resets():
    containment.reset_state()
    containment.update_profile({'enabled': True})
    containment.update_profile('bad')
    assert containment.enabled() is False


# --- reflex_contain tests ---

def _canary(status='firing'):
    return {'severity': 'CRITICAL', 'kind': 'ransomware_canary', 'category': 'ransomware', 'status': status}

def test_reflex_noop_when_disabled():
    containment.reset_state()
    assert containment.reflex_contain([_canary()]) is None

def test_reflex_isolates_and_kills_on_canary(monkeypatch):
    containment.reset_state()
    containment.update_profile({'enabled': True, 'killEncryptor': True})
    monkeypatch.setattr(containment, 'isolate_host', lambda p: {'status': 'success', 'exitCode': 0, 'stdout': '', 'stderr': ''})
    # killedTargets non-empty = a process actually died (see the F3 tests below).
    monkeypatch.setattr(containment, 'kill_encryptor', lambda p: {'status': 'success', 'exitCode': 0, 'stdout': '', 'stderr': '', 'killedTargets': ['1234']})
    res = containment.reflex_contain([_canary()])
    assert res == {'isolated': True, 'killed': True}

def test_reflex_ignores_mass_change(monkeypatch):
    containment.reset_state()
    containment.update_profile({'enabled': True})
    mass = {'severity': 'WARNING', 'kind': 'ransomware_mass_change', 'category': 'ransomware', 'status': 'firing'}
    assert containment.reflex_contain([mass]) is None

def test_reflex_fires_once_until_resolved(monkeypatch):
    containment.reset_state()
    containment.update_profile({'enabled': True, 'killEncryptor': False})
    monkeypatch.setattr(containment, 'isolate_host', lambda p: {'status': 'success', 'exitCode': 0, 'stdout': '', 'stderr': ''})
    called = {'k': False}
    monkeypatch.setattr(containment, 'kill_encryptor', lambda p: called.__setitem__('k', True) or {'status': 'success', 'exitCode': 0, 'stdout': '', 'stderr': ''})
    assert containment.reflex_contain([_canary()]) is not None
    assert called['k'] is False   # kill must not run when killEncryptor disabled
    assert containment.reflex_contain([_canary()]) is None       # latched
    containment.reflex_contain([_canary(status='resolved')])      # clears latch
    assert containment.reflex_contain([_canary()]) is not None


def test_is_isolated_reads_state(monkeypatch):
    monkeypatch.setattr(containment, '_load_state', lambda: {'isolated': True})
    assert containment.is_isolated() is True
    monkeypatch.setattr(containment, '_load_state', lambda: {'isolated': False})
    assert containment.is_isolated() is False
    monkeypatch.setattr(containment, '_load_state', lambda: {})
    assert containment.is_isolated() is False


def test_default_allow_hosts_includes_r2_when_creds(monkeypatch):
    import backup_agent
    monkeypatch.setattr(containment, '_monitor_host', lambda: 'monitor.example.com')
    backup_agent.configure({'paths': []}, {
        'repoUrl': 's3:https://acc.r2.cloudflarestorage.com/b',
        'resticPassword': 'p', 'r2KeyId': 'k', 'r2Secret': 's'})
    hosts = containment._default_allow_hosts()
    assert 'monitor.example.com' in hosts
    assert 'acc.r2.cloudflarestorage.com' in hosts


def test_default_allow_hosts_monitor_only_without_creds(monkeypatch):
    import backup_agent
    monkeypatch.setattr(containment, '_monitor_host', lambda: 'm.example')
    backup_agent.configure({'paths': []}, None)
    assert containment._default_allow_hosts() == ['m.example']


# --- F3: `killed` must mean "something actually died" ---------------------
# reflex_contain used `killed = kr['status'] != 'error'`. kill_encryptor
# returns _ok('...no targets killed') when its >=5MB/s heuristic finds
# nothing, so `killed` came back True while the encryptor was demonstrably
# still running and encrypting (measured live at 2MB/s during the 2026-07-28
# validation). That flag reaches operators as containment telemetry, so it
# must reflect a real termination, not merely a non-erroring call.

def test_kill_encryptor_reports_no_killed_targets_when_heuristic_finds_none(monkeypatch):
    monkeypatch.setattr(containment, '_heuristic_targets', lambda: [])
    res = containment.kill_encryptor({})
    assert res['killedTargets'] == []


def test_kill_encryptor_reports_the_targets_it_killed(monkeypatch):
    monkeypatch.setattr(containment, '_heuristic_targets', lambda: [4242])
    monkeypatch.setattr(containment, '_kill_pid',
                        lambda pid: {'exitCode': 0, 'stdout': '', 'stderr': ''})
    res = containment.kill_encryptor({})
    assert res['killedTargets'] == ['4242']


def test_reflex_reports_killed_false_when_nothing_was_killed(monkeypatch):
    """The Task 11 case: isolation fires, the low-and-slow encryptor survives."""
    containment.reset_state()
    containment.update_profile({'enabled': True, 'killEncryptor': True})
    monkeypatch.setattr(containment, 'isolate_host',
                        lambda p: {'status': 'success', 'exitCode': 0, 'stdout': '', 'stderr': ''})
    monkeypatch.setattr(containment, 'kill_encryptor',
                        lambda p: {'status': 'success', 'exitCode': 0, 'stdout': '',
                                   'stderr': '', 'killedTargets': []})
    res = containment.reflex_contain([_canary()])
    assert res == {'isolated': True, 'killed': False}


def test_reflex_reports_killed_true_only_on_a_real_kill(monkeypatch):
    containment.reset_state()
    containment.update_profile({'enabled': True, 'killEncryptor': True})
    monkeypatch.setattr(containment, 'isolate_host',
                        lambda p: {'status': 'success', 'exitCode': 0, 'stdout': '', 'stderr': ''})
    monkeypatch.setattr(containment, 'kill_encryptor',
                        lambda p: {'status': 'success', 'exitCode': 0, 'stdout': '',
                                   'stderr': '', 'killedTargets': ['4242']})
    res = containment.reflex_contain([_canary()])
    assert res == {'isolated': True, 'killed': True}


def test_reflex_killed_false_when_kill_result_omits_the_field(monkeypatch):
    """Fail safe: an unexpected/legacy result shape must not claim a kill."""
    containment.reset_state()
    containment.update_profile({'enabled': True, 'killEncryptor': True})
    monkeypatch.setattr(containment, 'isolate_host',
                        lambda p: {'status': 'success', 'exitCode': 0, 'stdout': '', 'stderr': ''})
    monkeypatch.setattr(containment, 'kill_encryptor',
                        lambda p: {'status': 'success', 'exitCode': 0, 'stdout': '', 'stderr': ''})
    res = containment.reflex_contain([_canary()])
    assert res == {'isolated': True, 'killed': False}


# ── Rule idempotence: netsh APPENDS, so repeated isolation stacks duplicates ──
# Observed live 2026-07-29: three attack cycles on the validation VM left three
# identical Greyline-AutoIR-Allow-DNS / -Allow-<ip> pairs. release_host deletes
# by name (which removes every duplicate), so it is cosmetic there -- but a rule
# whose name no longer matches (management IP changed between isolations) is
# ORPHANED, because release_host only deletes the names state recorded.

def _adds(calls):
    return [c for c in calls if 'add' in c and 'rule' in c]


def _deletes(calls):
    return [c for c in calls if 'delete' in c and 'rule' in c]


def test_isolate_host_clears_same_named_rules_before_adding(monkeypatch, tmp_path):
    """Every rule it is about to add is deleted first, so a second isolation
    cannot leave two rules with the same name."""
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_STATE_PATH', str(tmp_path / 'state.json'))
    monkeypatch.setattr(containment, '_resolve_ips', lambda host: ['203.0.113.5'])
    calls = []
    _mock_run(monkeypatch, calls)

    res = containment.isolate_host({'allowHosts': ['monitor.example.com']})

    assert res['status'] == 'success'
    added = {c[c.index([a for a in c if a.startswith('name=')][0])] for c in _adds(calls)}
    deleted = {[a for a in c if a.startswith('name=')][0] for c in _deletes(calls)}
    # every name added was cleared first
    assert added <= deleted, f'added but not pre-cleared: {added - deleted}'


def test_isolate_host_removes_orphaned_rules_from_a_prior_isolation(monkeypatch, tmp_path):
    """A previous isolation's rules are deleted even when their names differ from
    the new ones — otherwise release_host can never reach them."""
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_STATE_PATH', str(tmp_path / 'state.json'))
    # Prior isolation allowlisted a DIFFERENT management IP (subnet moved).
    containment._save_state({'isolated': True,
                             'rules': ['Greyline-AutoIR-Allow-DNS',
                                       'Greyline-AutoIR-Allow-198.51.100.9']})
    monkeypatch.setattr(containment, '_resolve_ips', lambda host: ['203.0.113.5'])
    calls = []
    _mock_run(monkeypatch, calls)

    containment.isolate_host({'allowHosts': ['monitor.example.com']})

    deleted = {[a for a in c if a.startswith('name=')][0] for c in _deletes(calls)}
    assert 'name=Greyline-AutoIR-Allow-198.51.100.9' in deleted


def test_isolate_host_succeeds_when_precleanup_finds_no_rules(monkeypatch, tmp_path):
    """netsh exits non-zero when no rule matches. That is the normal first-run
    case and must not be mistaken for a setup failure."""
    monkeypatch.setattr(containment, '_IS_WINDOWS', True)
    monkeypatch.setattr(containment, '_STATE_PATH', str(tmp_path / 'state.json'))
    monkeypatch.setattr(containment, '_resolve_ips', lambda host: ['203.0.113.5'])
    calls = []
    _mock_run_fail_on(monkeypatch, calls, 'delete')  # all deletes "fail"

    res = containment.isolate_host({'allowHosts': ['monitor.example.com']})

    assert res['status'] == 'success'
    with open(containment._STATE_PATH) as fh:
        assert json.load(fh)['isolated'] is True
