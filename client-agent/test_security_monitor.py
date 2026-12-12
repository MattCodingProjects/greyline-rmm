from unittest.mock import patch, MagicMock
import security_monitor as sm


def setup_function(_):
    sm._active.clear()
    sm._strike_count.clear()


def test_scan_still_runs_and_returns_list():
    # security checks (firewall/av/malware/updates/disk) must still execute without the CPU/RAM branches
    fake_disk = MagicMock()
    fake_disk.percent = 50.0
    fake_disk.free = 10 * 1024 ** 3
    with patch.object(sm.psutil, 'disk_usage', return_value=fake_disk), \
         patch.object(sm.psutil, 'process_iter', return_value=iter([])):
        out = sm.scan()
    assert isinstance(out, list)


# ── Unexpected-shutdown scan: pure parse/pair/format logic ──────────────────
from datetime import datetime, timezone, timedelta


def _iso(ts):
    return ts.strftime('%Y-%m-%dT%H:%M:%S.0000000Z')


SINCE = datetime(2026, 7, 1, tzinfo=timezone.utc)
T0 = datetime(2026, 7, 10, 14, 30, tzinfo=timezone.utc)


def test_parse_skips_malformed_old_and_unparseable_lines():
    stdout = '\n'.join([
        f'{_iso(T0)}|41',                      # good
        'garbage-no-pipe',                     # malformed → skip
        f'not-a-date|6008',                    # bad ts → skip
        f'{_iso(SINCE)}|6008',                 # ts == since → skip
        f'{_iso(T0 + timedelta(minutes=5))}|6008',  # good
    ])
    events, latest = sm._parse_shutdown_lines(stdout, SINCE)
    assert [(e[1]) for e in events] == ['41', '6008']
    assert latest == T0 + timedelta(minutes=5)


def test_parse_empty_stdout_returns_since_watermark():
    events, latest = sm._parse_shutdown_lines('', SINCE)
    assert events == []
    assert latest == SINCE


def test_pairing_collapses_41_and_6008_within_two_minutes():
    events, _ = sm._parse_shutdown_lines(
        f'{_iso(T0)}|41\n{_iso(T0 + timedelta(seconds=90))}|6008', SINCE)
    alerts = sm._build_shutdown_alerts(events)
    assert len(alerts) == 1
    assert alerts[0]['type'] == 'Unexpected Shutdown'
    assert alerts[0]['severity'] == 'WARNING'
    assert 'likely crash, freeze, power loss, or hard reset (Kernel-Power 41)' in alerts[0]['detail']


def test_events_beyond_window_are_separate_alerts():
    events, _ = sm._parse_shutdown_lines(
        f'{_iso(T0)}|41\n{_iso(T0 + timedelta(minutes=3))}|41', SINCE)
    alerts = sm._build_shutdown_alerts(events)
    assert len(alerts) == 2


def test_6008_only_keeps_dirty_shutdown_text():
    events, _ = sm._parse_shutdown_lines(f'{_iso(T0)}|6008', SINCE)
    alerts = sm._build_shutdown_alerts(events)
    assert len(alerts) == 1
    assert 'system was not shut down cleanly (EventLog 6008)' in alerts[0]['detail']
    assert alerts[0]['detail'].startswith('Dirty shutdown at ')


def _alerts_for(stdout):
    events, _ = sm._parse_shutdown_lines(stdout, SINCE)
    return sm._build_shutdown_alerts(events)


def test_bsod_41_with_known_code_names_it_with_params():
    # 0xEF = 239 = CRITICAL_PROCESS_DIED; params are decimal in the PS output
    alerts = _alerts_for(f'{_iso(T0)}|41|239|1|2|0|0')
    assert len(alerts) == 1
    d = alerts[0]['detail']
    assert 'BSOD 0x000000EF CRITICAL_PROCESS_DIED' in d
    assert '(params 0x1, 0x2, 0x0, 0x0)' in d
    assert d.startswith('Unexpected shutdown at ')


def test_bsod_41_with_unknown_code_shows_hex_only():
    alerts = _alerts_for(f'{_iso(T0)}|41|3735928559|0|0|0|0')  # 0xDEADBEEF
    d = alerts[0]['detail']
    assert 'BSOD 0xDEADBEEF' in d
    assert 'params' in d


def test_41_with_code_zero_is_power_loss_not_bsod():
    alerts = _alerts_for(f'{_iso(T0)}|41|0|0|0|0|0')
    d = alerts[0]['detail']
    assert 'BSOD' not in d
    assert 'power loss, hard reset, or hang (Kernel-Power 41, no bugcheck)' in d


def test_41_without_code_fields_keeps_generic_text():
    alerts = _alerts_for(f'{_iso(T0)}|41')
    assert 'likely crash, freeze, power loss, or hard reset (Kernel-Power 41)' in alerts[0]['detail']


def test_1001_dump_path_joins_its_41_group():
    stdout = '\n'.join([
        f'{_iso(T0)}|41|239|1|2|0|0',
        f'{_iso(T0 + timedelta(seconds=30))}|1001|0x000000ef (0x1, 0x2, 0x0, 0x0)|C:\\Windows\\MEMORY.DMP',
    ])
    alerts = _alerts_for(stdout)
    assert len(alerts) == 1
    d = alerts[0]['detail']
    assert 'BSOD 0x000000EF CRITICAL_PROCESS_DIED' in d
    assert '; dump: C:\\Windows\\MEMORY.DMP' in d


def test_1001_only_uses_bugcheck_string_verbatim():
    alerts = _alerts_for(f'{_iso(T0)}|1001|0x0000007e (0xa, 0xb, 0xc, 0xd)|C:\\dumps\\a.dmp')
    d = alerts[0]['detail']
    assert 'BSOD 0x0000007e (0xa, 0xb, 0xc, 0xd)' in d
    assert '; dump: C:\\dumps\\a.dmp' in d


def test_1001_dump_path_with_pipe_does_not_shift_fields():
    alerts = _alerts_for(f'{_iso(T0)}|1001|0x00000050 (0x0, 0x0, 0x0, 0x0)|C:\\odd|name.dmp')
    assert '; dump: C:\\odd|name.dmp' in alerts[0]['detail']


def test_41_with_garbage_code_falls_back_to_generic():
    alerts = _alerts_for(f'{_iso(T0)}|41|notanumber|x|y|z|w')
    assert 'likely crash, freeze, power loss, or hard reset (Kernel-Power 41)' in alerts[0]['detail']


def test_ps_script_queries_bugcheck_provider_and_never_message():
    # The scan builds its PS script from a template; assert on the source to
    # pin the locale-safety contract (Properties, not Message) and the 1001 query.
    import inspect
    src = inspect.getsource(sm._check_unexpected_shutdowns)
    assert "ProviderName='BugCheck'" in src
    assert 'Properties[0].Value' in src
    assert '$_.Message' not in src


# ── Shutdown-state path: durable location on a frozen Windows exe ──────────
# PyInstaller ONEFILE resolves __file__ inside the per-process _MEIPASS temp
# dir, which is deleted at process exit — a frozen Windows agent must persist
# the watermark under the durable ProgramData state dir instead (matches
# CONFIG_DIR in windows_install.py). Dev runs and macOS keep the old path.

def test_shutdown_state_path_uses_programdata_when_frozen_windows(monkeypatch):
    monkeypatch.setattr(sm, '_IS_WINDOWS', True)
    monkeypatch.setattr(sm.sys, 'frozen', True, raising=False)
    monkeypatch.setenv('PROGRAMDATA', r'C:\ProgramData')
    path = sm._shutdown_state_path()
    assert str(path) == r'C:\ProgramData\Greyline\.shutdown_state.json'


def test_shutdown_state_path_falls_back_to_hardcoded_programdata_root(monkeypatch):
    monkeypatch.setattr(sm, '_IS_WINDOWS', True)
    monkeypatch.setattr(sm.sys, 'frozen', True, raising=False)
    monkeypatch.delenv('PROGRAMDATA', raising=False)
    path = sm._shutdown_state_path()
    assert str(path) == r'C:\ProgramData\Greyline\.shutdown_state.json'


def test_shutdown_state_path_is_module_relative_when_not_frozen(monkeypatch):
    monkeypatch.setattr(sm, '_IS_WINDOWS', True)
    monkeypatch.setattr(sm.sys, 'frozen', False, raising=False)
    path = sm._shutdown_state_path()
    assert path == sm.Path(sm.__file__).parent / '.shutdown_state.json'


def test_shutdown_state_path_is_module_relative_on_non_windows(monkeypatch):
    monkeypatch.setattr(sm, '_IS_WINDOWS', False)
    monkeypatch.setattr(sm.sys, 'frozen', True, raising=False)
    path = sm._shutdown_state_path()
    assert path == sm.Path(sm.__file__).parent / '.shutdown_state.json'


# ── 41-before-1001 scan race: hold back not-yet-ready events ───────────────
# BugCheck 1001 can log minutes after Kernel-Power 41 (WER dump finalization).
# A scan landing between them must not alert on the orphaned 41 or advance
# the watermark past it — otherwise the next scan's 1001 produces a second,
# differently-worded alert for the same BSOD.

def test_recent_event_within_pairing_window_is_held_back():
    now = T0 + timedelta(seconds=60)  # 60s younger than now, within 120s window
    events, latest = sm._parse_shutdown_lines(f'{_iso(T0)}|41', SINCE, now=now)
    assert events == []
    assert latest == SINCE


def test_event_included_once_pairing_window_has_elapsed():
    now = T0 + timedelta(minutes=3)  # 180s > 120s window
    events, latest = sm._parse_shutdown_lines(f'{_iso(T0)}|41', SINCE, now=now)
    assert len(events) == 1
    assert latest == T0


def test_41_then_1001_scan_race_pairs_into_one_alert_not_two():
    # 41 at T0, its 1001 companion 30s later; a scan running with `now` far in
    # the future (i.e. well past both events) must still pair them into ONE
    # alert, same as if both had been observed in a single scan.
    stdout = '\n'.join([
        f'{_iso(T0)}|41|239|1|2|0|0',
        f'{_iso(T0 + timedelta(seconds=30))}|1001|0x000000ef (0x1, 0x2, 0x0, 0x0)|C:\\Windows\\MEMORY.DMP',
    ])
    far_future = T0 + timedelta(days=1)
    events, latest = sm._parse_shutdown_lines(stdout, SINCE, now=far_future)
    alerts = sm._build_shutdown_alerts(events)
    assert len(alerts) == 1
    assert 'BSOD 0x000000EF CRITICAL_PROCESS_DIED' in alerts[0]['detail']
    assert latest == T0 + timedelta(seconds=30)


# ── macOS updates check throttle (battery-drain fix) ────────────────────────
def test_macos_update_check_throttled_to_interval():
    sm._active.clear()
    sm._strike_count.clear()
    sm._last_macos_update_scan_at = 0.0

    fake = MagicMock()
    fake.stdout = '* Label: macOS Sequoia 15.6\n'
    fake.stderr = ''
    with patch.object(sm.subprocess, 'run', return_value=fake) as run_mock:
        # First call runs the subprocess and fires the pending-updates alert.
        out1 = sm._check_os_updates_macos(now=1000.0)
        assert run_mock.call_count == 1
        assert any(a.get('type') == 'macOS Updates Available' for a in out1)

        # A call within the 24h window does NOT spawn softwareupdate and is silent.
        out2 = sm._check_os_updates_macos(now=1000.0 + 100)
        assert run_mock.call_count == 1        # unchanged — throttled
        assert out2 == []
        # os_updates state preserved across the skipped cycle (not cleared).
        assert 'os_updates' in sm._active

        # A call after the window runs the subprocess again.
        sm._check_os_updates_macos(now=1000.0 + sm._MACOS_UPDATE_CHECK_INTERVAL + 1)
        assert run_mock.call_count == 2


def test_macos_update_check_first_call_runs_immediately():
    sm._active.clear()
    sm._strike_count.clear()
    sm._last_macos_update_scan_at = 0.0
    fake = MagicMock()
    fake.stdout = 'No new software available.\n'
    fake.stderr = ''
    with patch.object(sm.subprocess, 'run', return_value=fake) as run_mock:
        sm._check_os_updates_macos(now=50.0)   # even a small now beats last=0.0
        assert run_mock.call_count == 1


def test_macos_update_check_failure_does_not_stamp_throttle():
    """Fix 2: a failed subprocess.run must NOT stamp the throttle.

    If the first post-boot call fails (e.g. no network yet right after a
    laptop wakes from sleep, or the 30s timeout raises), the check must retry
    on the very next security cycle instead of silently waiting out a full
    _MACOS_UPDATE_CHECK_INTERVAL for a check that never actually ran.
    """
    sm._active.clear()
    sm._strike_count.clear()
    sm._last_macos_update_scan_at = 0.0

    with patch.object(sm.subprocess, 'run', side_effect=Exception('net down')) as run_mock:
        out1 = sm._check_os_updates_macos(now=1000.0)
        assert out1 == []
        assert run_mock.call_count == 1
        # The throttle timestamp must be unchanged (still the 0.0 sentinel) —
        # the exception must not have stamped it.
        assert sm._last_macos_update_scan_at == 0.0

        # A call only slightly later (well within the 24h window) must still
        # ATTEMPT the subprocess again, because the previous attempt failed.
        out2 = sm._check_os_updates_macos(now=1000.0 + 5)
        assert out2 == []
        assert run_mock.call_count == 2
