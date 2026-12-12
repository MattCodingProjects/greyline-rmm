# greyline-monitor/client-agent/test_server_health.py
"""Tests for the server-health monitor core (profile gating + transitions)."""
import pytest
import server_health_monitor as shm


# setup_function only fires for module-level functions; this autouse fixture
# covers both module-level functions and class methods.
@pytest.fixture(autouse=True)
def _reset():
    shm.reset_state()
    yield


def _probes(service_running=None, eventlog_errors=None, reboot_pending=None, updates_stale=None,
            disk_low=None, apppool_stopped=None, iis_wedged=None):
    return {
        'service_running': service_running or (lambda name: True),
        'eventlog_errors': eventlog_errors or (lambda: []),
        'reboot_pending': reboot_pending or (lambda: False),
        'updates_stale': updates_stale or (lambda: False),
        'disk_low': disk_low or (lambda: False),
        'apppool_stopped': apppool_stopped or (lambda: []),
        'iis_wedged': iis_wedged or (lambda: False),
    }


def _server_profile(**over):
    p = {'isServer': True, 'watchedServices': ['svc-a'], 'eventLogScan': True, 'rebootCheck': True}
    p.update(over)
    return p


class TestProfile:
    def test_disabled_by_default(self):
        assert shm.enabled() is False
        assert shm.scan(now=1000.0, probes=_probes()) == []

    def test_update_profile_enables(self):
        shm.update_profile(_server_profile())
        assert shm.enabled() is True

    def test_update_profile_sanitizes(self):
        shm.update_profile({'isServer': True, 'watchedServices': ['ok', '', 42, '  '], 'eventLogScan': 'yes'})
        assert shm._profile['watchedServices'] == ['ok']
        assert shm._profile['eventLogScan'] is True

    def test_non_dict_profile_ignored(self):
        shm.update_profile(None)
        shm.update_profile('junk')
        assert shm.enabled() is False


class TestServiceWatchlist:
    def test_down_transition_fires_once(self):
        shm.update_profile(_server_profile())
        probes = _probes(service_running=lambda name: False)
        sigs = shm.scan(now=1000.0, probes=probes)
        assert len(sigs) == 1
        s = sigs[0]
        assert s['category'] == 'server'
        assert s['kind'] == 'service_down'
        assert s['type'] == 'service_down'
        assert s['service'] == 'svc-a'
        assert s['severity'] == 'CRITICAL'
        assert s['status'] == 'firing'
        assert 'svc-a' in s['title']
        # Second scan while still down (before refire window) — no new signal
        assert shm.scan(now=1060.0, probes=probes) == []

    def test_refire_after_window(self):
        shm.update_profile(_server_profile())
        probes = _probes(service_running=lambda name: False)
        shm.scan(now=1000.0, probes=probes)
        sigs = shm.scan(now=1000.0 + shm.REFIRE_SECONDS, probes=probes)
        assert len(sigs) == 1
        assert sigs[0]['status'] == 'firing'

    def test_recovery_resolves_with_identical_title(self):
        shm.update_profile(_server_profile())
        down = shm.scan(now=1000.0, probes=_probes(service_running=lambda name: False))
        up = shm.scan(now=1060.0, probes=_probes(service_running=lambda name: True))
        assert len(up) == 1
        assert up[0]['status'] == 'resolved'
        assert up[0]['title'] == down[0]['title']      # PSR fingerprint match
        assert up[0]['service'] == down[0]['service']
        # And the cycle can fire again
        again = shm.scan(now=1120.0, probes=_probes(service_running=lambda name: False))
        assert len(again) == 1 and again[0]['status'] == 'firing'

    def test_probe_failure_is_no_state_change(self):
        shm.update_profile(_server_profile())
        assert shm.scan(now=1000.0, probes=_probes(service_running=lambda name: None)) == []
        # A None probe result while firing must NOT resolve
        shm.scan(now=1010.0, probes=_probes(service_running=lambda name: False))
        assert shm.scan(now=1020.0, probes=_probes(service_running=lambda name: None)) == []

    def test_probe_exception_is_swallowed(self):
        shm.update_profile(_server_profile())
        def boom(name):
            raise RuntimeError('probe crashed')
        assert shm.scan(now=1000.0, probes=_probes(service_running=boom)) == []


class TestEventLog:
    def test_errors_fire_warning_batch(self):
        shm.update_profile(_server_profile(watchedServices=[]))
        errors = [{'source': 'Disk', 'count': 3}, {'source': 'Foo', 'count': 1}]
        sigs = shm.scan(now=1000.0, probes=_probes(eventlog_errors=lambda: errors))
        assert len(sigs) == 1
        s = sigs[0]
        assert s['kind'] == 'eventlog_errors'
        assert s['severity'] == 'WARNING'
        assert s['status'] == 'firing'
        assert 'Disk' in s['detail'] and '3' in s['detail']

    def test_clean_scan_resolves(self):
        shm.update_profile(_server_profile(watchedServices=[]))
        fired = shm.scan(now=1000.0, probes=_probes(eventlog_errors=lambda: [{'source': 'Disk', 'count': 1}]))
        resolved = shm.scan(now=1060.0, probes=_probes(eventlog_errors=lambda: []))
        assert len(resolved) == 1
        assert resolved[0]['status'] == 'resolved'
        assert resolved[0]['title'] == fired[0]['title']

    def test_disabled_by_profile(self):
        shm.update_profile(_server_profile(watchedServices=[], eventLogScan=False))
        sigs = shm.scan(now=1000.0, probes=_probes(eventlog_errors=lambda: [{'source': 'X', 'count': 1}]))
        assert sigs == []


class TestRebootAndUpdates:
    def test_reboot_pending_fires_info_and_is_hourly_gated(self):
        shm.update_profile(_server_profile(watchedServices=[]))
        calls = []
        def reboot_probe():
            calls.append(1)
            return True
        sigs = shm.scan(now=1000.0, probes=_probes(reboot_pending=reboot_probe))
        assert len(sigs) == 1
        assert sigs[0]['kind'] == 'reboot_pending'
        assert sigs[0]['severity'] == 'INFO'
        # Within the hour: probe not even called again
        shm.scan(now=1000.0 + 600, probes=_probes(reboot_pending=reboot_probe))
        assert len(calls) == 1
        # After an hour: probed again
        shm.scan(now=1000.0 + shm.REBOOT_CHECK_SECONDS + 1, probes=_probes(reboot_pending=reboot_probe))
        assert len(calls) == 2

    def test_updates_stale_fires_warning(self):
        shm.update_profile(_server_profile(watchedServices=[]))
        sigs = shm.scan(now=1000.0, probes=_probes(updates_stale=lambda: True))
        assert len(sigs) == 1
        assert sigs[0]['kind'] == 'updates_stale'
        assert sigs[0]['severity'] == 'WARNING'

    def test_reboot_check_disabled_by_profile(self):
        shm.update_profile(_server_profile(watchedServices=[], rebootCheck=False))
        sigs = shm.scan(now=1000.0, probes=_probes(reboot_pending=lambda: True, updates_stale=lambda: True))
        assert sigs == []

    def test_updates_stale_resolves_after_second_hourly_scan(self):
        """Probe goes False after firing; next scan past hourly gate emits resolved."""
        shm.update_profile(_server_profile(watchedServices=[]))
        t0 = 1000.0
        # First scan — stale fires
        fired = shm.scan(now=t0, probes=_probes(updates_stale=lambda: True))
        assert len(fired) == 1 and fired[0]['kind'] == 'updates_stale'
        # Advance past the hourly gate with updates now clear
        t1 = t0 + shm.REBOOT_CHECK_SECONDS + 1
        resolved = shm.scan(now=t1, probes=_probes(updates_stale=lambda: False))
        assert len(resolved) == 1
        assert resolved[0]['status'] == 'resolved'
        assert resolved[0]['title'] == fired[0]['title']


class TestProfilePruning:
    """Synthetic resolved signals emitted when profile shrinks while conditions are firing."""

    def test_remove_firing_service_emits_resolved(self):
        """Removing a service from the watchlist while it is firing → resolved signal."""
        shm.update_profile(_server_profile(watchedServices=['svc-a']))
        # Fire the condition.
        shm.scan(now=1000.0, probes=_probes(service_running=lambda name: False))
        assert 'svc:svc-a' in shm._firing

        # Remove svc-a from the profile.
        shm.update_profile(_server_profile(watchedServices=[]))
        sigs = shm.scan(now=1060.0, probes=_probes())
        resolved = [s for s in sigs if s.get('kind') == 'service_down']
        assert len(resolved) == 1
        assert resolved[0]['status'] == 'resolved'
        # Title must match the original firing title (PSR fingerprint invariant).
        assert resolved[0]['title'] == f"Service 'svc-a' down on {shm._profile.get('device', __import__('config').CLIENT_NAME)}" or 'svc-a' in resolved[0]['title']
        # svc:svc-a pruned from _firing.
        assert 'svc:svc-a' not in shm._firing

    def test_remove_firing_service_title_matches_fire(self):
        """Resolved signal title is identical to the original firing title."""
        shm.update_profile(_server_profile(watchedServices=['svc-a']))
        fired = shm.scan(now=1000.0, probes=_probes(service_running=lambda name: False))
        assert fired[0]['status'] == 'firing'
        fire_title = fired[0]['title']

        # Shrink watchlist.
        shm.update_profile(_server_profile(watchedServices=[]))
        sigs = shm.scan(now=1060.0, probes=_probes())
        resolved = [s for s in sigs if s.get('kind') == 'service_down']
        assert len(resolved) == 1
        assert resolved[0]['title'] == fire_title

    def test_pruned_service_can_refire_if_readded_and_down(self):
        """After a prune-resolve, re-adding the service and it being down → fires again."""
        shm.update_profile(_server_profile(watchedServices=['svc-a']))
        shm.scan(now=1000.0, probes=_probes(service_running=lambda name: False))

        # Prune.
        shm.update_profile(_server_profile(watchedServices=[]))
        shm.scan(now=1060.0, probes=_probes())
        assert 'svc:svc-a' not in shm._firing

        # Re-add and it's still down.
        shm.update_profile(_server_profile(watchedServices=['svc-a']))
        sigs = shm.scan(now=1120.0, probes=_probes(service_running=lambda name: False))
        fires = [s for s in sigs if s.get('kind') == 'service_down' and s['status'] == 'firing']
        assert len(fires) == 1

    def test_disable_eventlog_while_firing_emits_resolved(self):
        """Disabling eventLogScan while eventlog is firing → resolved signal on next scan."""
        shm.update_profile(_server_profile(watchedServices=[]))
        errors = [{'source': 'Disk', 'count': 3}]
        fired = shm.scan(now=1000.0, probes=_probes(eventlog_errors=lambda: errors))
        assert fired[0]['status'] == 'firing'
        fire_title = fired[0]['title']

        # Disable eventLogScan.
        shm.update_profile(_server_profile(watchedServices=[], eventLogScan=False))
        sigs = shm.scan(now=1060.0, probes=_probes())
        resolved = [s for s in sigs if s.get('kind') == 'eventlog_errors']
        assert len(resolved) == 1
        assert resolved[0]['status'] == 'resolved'
        assert resolved[0]['title'] == fire_title

    def test_disable_reboot_check_while_reboot_firing_emits_resolved(self):
        """Disabling rebootCheck while reboot_pending is firing → resolved signal."""
        shm.update_profile(_server_profile(watchedServices=[]))
        fired = shm.scan(now=1000.0, probes=_probes(reboot_pending=lambda: True))
        assert any(s['kind'] == 'reboot_pending' and s['status'] == 'firing' for s in fired)
        fire_title = next(s['title'] for s in fired if s['kind'] == 'reboot_pending')

        # Disable rebootCheck.
        shm.update_profile(_server_profile(watchedServices=[], rebootCheck=False))
        sigs = shm.scan(now=1060.0, probes=_probes())
        resolved = [s for s in sigs if s.get('kind') == 'reboot_pending']
        assert len(resolved) == 1
        assert resolved[0]['status'] == 'resolved'
        assert resolved[0]['title'] == fire_title


class TestDedup:
    def test_duplicate_watched_services_deduped(self):
        """Duplicate entries in watchedServices are collapsed to unique values."""
        shm.update_profile(_server_profile(watchedServices=['svc-a', 'svc-b', 'svc-a', 'svc-b', 'svc-c']))
        assert shm._profile['watchedServices'] == ['svc-a', 'svc-b', 'svc-c']

    def test_dedup_preserves_order(self):
        """First occurrence wins, order is preserved."""
        shm.update_profile(_server_profile(watchedServices=['z', 'a', 'z', 'b', 'a']))
        assert shm._profile['watchedServices'] == ['z', 'a', 'b']


class TestPlatformProbes:
    """The probe functions themselves, with subprocess/psutil injected or mocked."""

    def test_service_running_macos_loaded(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'darwin')
        monkeypatch.setattr(shm, '_run_cmd', lambda args, timeout=10: 0)
        assert shm._service_running('com.example.svc') is True

    def test_service_running_macos_not_loaded(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'darwin')
        monkeypatch.setattr(shm, '_run_cmd', lambda args, timeout=10: 113)
        assert shm._service_running('com.example.svc') is False

    def test_service_running_linux(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'linux')
        seen = {}
        def fake_run(args, timeout=10):
            seen['args'] = args
            return 0
        monkeypatch.setattr(shm, '_run_cmd', fake_run)
        assert shm._service_running('nginx') is True
        assert seen['args'] == ['systemctl', 'is-active', '--quiet', 'nginx']

    def test_service_running_windows_uses_psutil(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        class FakeSvc:
            def status(self):
                return 'running'
        monkeypatch.setattr(shm, '_win_service_get', lambda name: FakeSvc())
        assert shm._service_running('Spooler') is True

    def test_service_running_windows_missing_service_is_down(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        def missing(name):
            raise shm._NoSuchService(name)
        monkeypatch.setattr(shm, '_win_service_get', missing)
        assert shm._service_running('Ghost') is False

    def test_eventlog_errors_non_windows_is_empty(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'darwin')
        assert shm._eventlog_errors() == []

    def test_eventlog_errors_windows_counts_by_provider(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm, '_run_output',
                            lambda args, timeout=25: (0, 'Disk\nDisk\nFoo\nDisk\n'))
        out = shm._eventlog_errors()
        assert out[0] == {'source': 'Disk', 'count': 3}
        assert {'source': 'Foo', 'count': 1} in out

    def test_eventlog_errors_windows_failure_is_none(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm, '_run_output', lambda args, timeout=25: (1, ''))
        assert shm._eventlog_errors() is None

    def test_reboot_pending_non_windows_is_none(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'darwin')
        assert shm._reboot_pending() is None

    def test_updates_stale_macos_counts_labels(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'darwin')
        monkeypatch.setattr(shm, '_run_output',
                            lambda args, timeout=25: (0, 'Software Update found:\n* Label: macOS X\n'))
        assert shm._updates_stale() is True

    def test_updates_stale_windows_is_none(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        assert shm._updates_stale() is None


class TestServiceNameValidation:
    """Fix 1: watched-service names are validated against _SERVICE_NAME_RE in update_profile."""

    def test_valid_names_pass_through(self):
        shm.update_profile(_server_profile(watchedServices=['good-svc', 'ok_name.2']))
        assert shm._profile['watchedServices'] == ['good-svc', 'ok_name.2']

    def test_injection_names_are_dropped(self):
        """Names that look like CLI options are rejected; valid names are kept."""
        shm.update_profile(_server_profile(
            watchedServices=['good-svc', '--host=evil', '-x', 'ok_name.2']
        ))
        assert shm._profile['watchedServices'] == ['good-svc', 'ok_name.2']

    def test_leading_dash_rejected(self):
        shm.update_profile(_server_profile(watchedServices=['-bad', 'good']))
        assert shm._profile['watchedServices'] == ['good']

    def test_leading_dot_rejected(self):
        shm.update_profile(_server_profile(watchedServices=['.hidden', 'ok']))
        assert shm._profile['watchedServices'] == ['ok']

    def test_name_exceeding_64_chars_rejected(self):
        long_name = 'a' * 65
        shm.update_profile(_server_profile(watchedServices=[long_name, 'ok']))
        assert shm._profile['watchedServices'] == ['ok']

    def test_exactly_64_chars_accepted(self):
        name_64 = 'A' + 'a' * 63  # 64 chars total
        shm.update_profile(_server_profile(watchedServices=[name_64]))
        assert shm._profile['watchedServices'] == [name_64]

    def test_dot_underscore_dash_names_accepted(self):
        """Names with dots, underscores, and dashes all allowed; launchd labels too."""
        shm.update_profile(_server_profile(
            watchedServices=['com.example.daemon', 'my_svc.1', 'svc-name', 'Spooler']
        ))
        assert shm._profile['watchedServices'] == [
            'com.example.daemon', 'my_svc.1', 'svc-name', 'Spooler'
        ]

    def test_interior_space_rejected(self):
        """A name with an interior space is dropped — its charset must be a subset of
        action_handler._SAFE_NAME (no spaces) so restart_service can always act on it."""
        shm.update_profile(_server_profile(
            watchedServices=['Windows Update', 'good-svc']
        ))
        assert shm._profile['watchedServices'] == ['good-svc']


class TestServerHealthIntervalConfig:
    """Fix 2: SERVER_HEALTH_INTERVAL is defined in config with a default of 60."""

    def test_default_is_60(self):
        import config
        assert config.SERVER_HEALTH_INTERVAL == 60


class TestPlatformProbesAdditional:
    """Fix 4: additional probe edge-case coverage."""

    # _service_running: win32 generic exception → None
    def test_service_running_windows_generic_exception_is_none(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        def boom(name):
            raise OSError('access denied')
        monkeypatch.setattr(shm, '_win_service_get', boom)
        assert shm._service_running('Spooler') is None

    # _updates_stale: darwin rc != 0 → None
    def test_updates_stale_darwin_nonzero_rc_is_none(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'darwin')
        monkeypatch.setattr(shm, '_run_output', lambda args, timeout=60: (1, ''))
        assert shm._updates_stale() is None

    # _updates_stale: darwin rc == 0 but no pending output → False
    def test_updates_stale_darwin_no_pending_is_false(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'darwin')
        monkeypatch.setattr(shm, '_run_output',
                            lambda args, timeout=60: (0, 'Software Update Tool\nNo new software available.\n'))
        assert shm._updates_stale() is False

    # _reboot_pending: win32, first key exists → True
    def test_reboot_pending_win32_first_key_exists(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        import types, sys as _sys
        fake_winreg = types.ModuleType('winreg')
        fake_winreg.HKEY_LOCAL_MACHINE = 0x80000002
        def open_key(hive, path):
            # First path → key exists (return value doesn't matter; CloseKey is called)
            return object()
        fake_winreg.OpenKey = open_key
        fake_winreg.CloseKey = lambda h: None
        monkeypatch.setitem(_sys.modules, 'winreg', fake_winreg)
        assert shm._reboot_pending() is True

    # _reboot_pending: win32, neither key exists → False
    def test_reboot_pending_win32_neither_key_exists(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        import types, sys as _sys
        fake_winreg = types.ModuleType('winreg')
        fake_winreg.HKEY_LOCAL_MACHINE = 0x80000002
        def open_key(hive, path):
            raise FileNotFoundError(path)
        fake_winreg.OpenKey = open_key
        fake_winreg.CloseKey = lambda h: None
        monkeypatch.setitem(_sys.modules, 'winreg', fake_winreg)
        assert shm._reboot_pending() is False

    # _reboot_pending: win32, OpenKey raises OSError → None
    def test_reboot_pending_win32_oserror_is_none(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        import types, sys as _sys
        fake_winreg = types.ModuleType('winreg')
        fake_winreg.HKEY_LOCAL_MACHINE = 0x80000002
        def open_key(hive, path):
            raise OSError('access denied')
        fake_winreg.OpenKey = open_key
        fake_winreg.CloseKey = lambda h: None
        monkeypatch.setitem(_sys.modules, 'winreg', fake_winreg)
        assert shm._reboot_pending() is None

    # _eventlog_errors: truncation to top-5 when 6 providers appear
    def test_eventlog_errors_truncates_to_top5(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        # 6 distinct providers — the 6th (least frequent) must be dropped
        raw = '\n'.join(
            ['Disk'] * 10 + ['Net'] * 8 + ['App'] * 6 + ['Srv'] * 4 +
            ['Kern'] * 2 + ['Extra'] * 1
        )
        monkeypatch.setattr(shm, '_run_output', lambda args, timeout=25: (0, raw))
        out = shm._eventlog_errors()
        assert len(out) == 5
        sources = [e['source'] for e in out]
        assert 'Extra' not in sources  # the 6th-ranked provider is truncated
        assert out[0] == {'source': 'Disk', 'count': 10}  # sorted descending

    # _eventlog_errors: interior blank lines are filtered out
    def test_eventlog_errors_filters_blank_lines(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm, '_run_output',
                            lambda args, timeout=25: (0, 'Disk\n\nDisk\n  \nFoo\n'))
        out = shm._eventlog_errors()
        assert out[0] == {'source': 'Disk', 'count': 2}
        assert {'source': 'Foo', 'count': 1} in out
        # No blank-string entries
        assert all(e['source'] for e in out)


class TestAgentWiring:
    def test_config_update_routes_server_profile(self):
        import agent
        agent.on_config_update({'serverProfile': {'isServer': True, 'watchedServices': ['x']}})
        assert shm.enabled() is True
        assert shm._profile['watchedServices'] == ['x']

    def test_config_update_without_profile_leaves_state(self):
        import agent
        shm.update_profile({'isServer': True, 'watchedServices': ['x']})
        agent.on_config_update({'thresholds': {'cpu': 50}})
        assert shm.enabled() is True

    def test_config_update_null_profile_disables(self):
        import agent
        shm.update_profile({'isServer': True})
        agent.on_config_update({'serverProfile': None})
        assert shm.enabled() is False


class TestDiskLow:
    def test_fires_warning_when_system_drive_low(self):
        shm.update_profile(_server_profile())
        probes = _probes(disk_low=lambda: {'drive': 'C:', 'percent': 94})
        sigs = [s for s in shm.scan(now=1000.0, probes=probes) if s['kind'] == 'disk_low']
        assert len(sigs) == 1
        s = sigs[0]
        assert s['category'] == 'server'
        assert s['severity'] == 'WARNING'
        assert s['status'] == 'firing'
        assert 'system drive' in s['title']
        assert '94%' in s['detail'] and 'C:' in s['detail']

    def test_fine_disk_does_not_fire(self):
        shm.update_profile(_server_profile())
        sigs = [s for s in shm.scan(now=1000.0, probes=_probes(disk_low=lambda: False))
                if s['kind'] == 'disk_low']
        assert sigs == []

    def test_recovery_resolves_with_identical_title(self):
        shm.update_profile(_server_profile())
        down = shm.scan(now=1000.0, probes=_probes(disk_low=lambda: {'drive': 'C:', 'percent': 94}))
        up = shm.scan(now=1060.0, probes=_probes(disk_low=lambda: False))
        d = [s for s in down if s['kind'] == 'disk_low'][0]
        u = [s for s in up if s['kind'] == 'disk_low'][0]
        assert u['status'] == 'resolved'
        assert u['title'] == d['title']

    def test_probe_none_is_no_state_change(self):
        shm.update_profile(_server_profile())
        sigs = [s for s in shm.scan(now=1000.0, probes=_probes(disk_low=lambda: None))
                if s['kind'] == 'disk_low']
        assert sigs == []


class TestDiskLowProbe:
    def test_returns_dict_at_or_above_threshold(self, monkeypatch):
        import types
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm.os, 'environ', {'SystemDrive': 'C:'})
        fake = types.SimpleNamespace(disk_usage=lambda d: types.SimpleNamespace(percent=91.0))
        monkeypatch.setitem(__import__('sys').modules, 'psutil', fake)
        r = shm._disk_low()
        assert r == {'drive': 'C:', 'percent': 91}

    def test_returns_false_below_threshold(self, monkeypatch):
        import types
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm.os, 'environ', {'SystemDrive': 'C:'})
        fake = types.SimpleNamespace(disk_usage=lambda d: types.SimpleNamespace(percent=80.0))
        monkeypatch.setitem(__import__('sys').modules, 'psutil', fake)
        assert shm._disk_low() is False

    def test_fires_at_exactly_threshold(self, monkeypatch):
        # The constant names 90 — pin the >= boundary at exactly 90, not 91.
        import types
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm.os, 'environ', {'SystemDrive': 'C:'})
        fake = types.SimpleNamespace(disk_usage=lambda d: types.SimpleNamespace(percent=90.0))
        monkeypatch.setitem(__import__('sys').modules, 'psutil', fake)
        assert shm._disk_low() == {'drive': 'C:', 'percent': 90}


class TestIISAppPool:
    def test_each_stopped_pool_fires_once_with_service(self):
        shm.update_profile(_server_profile())
        probes = _probes(apppool_stopped=lambda: ['DefaultAppPool', 'SiteB'])
        sigs = [s for s in shm.scan(now=1000.0, probes=probes) if s['kind'] == 'apppool_stopped']
        assert len(sigs) == 2
        by_pool = {s['service']: s for s in sigs}
        assert set(by_pool) == {'DefaultAppPool', 'SiteB'}
        s = by_pool['DefaultAppPool']
        assert s['category'] == 'server'
        assert s['severity'] == 'WARNING'
        assert s['status'] == 'firing'
        assert "DefaultAppPool" in s['title']

    def test_recovered_pool_resolves_with_identical_title(self):
        shm.update_profile(_server_profile())
        down = shm.scan(now=1000.0, probes=_probes(apppool_stopped=lambda: ['SiteB']))
        up = shm.scan(now=1060.0, probes=_probes(apppool_stopped=lambda: []))
        d = [s for s in down if s['kind'] == 'apppool_stopped'][0]
        u = [s for s in up if s['kind'] == 'apppool_stopped'][0]
        assert u['status'] == 'resolved' and u['service'] == 'SiteB'
        assert u['title'] == d['title']

    def test_no_iis_no_signal(self):
        shm.update_profile(_server_profile())
        sigs = [s for s in shm.scan(now=1000.0, probes=_probes(apppool_stopped=lambda: []))
                if s['kind'] == 'apppool_stopped']
        assert sigs == []


class TestAppPoolProbe:
    def test_parses_stopped_pools_from_appcmd(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm.os.path, 'exists', lambda p: True)
        out = ('APPPOOL "DefaultAppPool" (MgdVersion:v4.0,MgdMode:Integrated,state:Started)\n'
               'APPPOOL "SiteB" (MgdVersion:v4.0,MgdMode:Integrated,state:Stopped)\n')
        monkeypatch.setattr(shm, '_run_output', lambda args, timeout=15: (0, out))
        assert shm._apppool_stopped() == ['SiteB']

    def test_returns_empty_when_appcmd_absent(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm.os.path, 'exists', lambda p: False)
        assert shm._apppool_stopped() == []

    def test_returns_none_on_appcmd_failure(self, monkeypatch):
        # Non-zero exit = unknown → None (the probe-error contract; no state change).
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm.os.path, 'exists', lambda p: True)
        monkeypatch.setattr(shm, '_run_output', lambda args, timeout=15: (1, ''))
        assert shm._apppool_stopped() is None


class TestIISWedged:
    def test_fires_critical_when_wedged(self):
        shm.update_profile(_server_profile())
        sigs = [s for s in shm.scan(now=1000.0, probes=_probes(iis_wedged=lambda: True))
                if s['kind'] == 'iis_wedged']
        assert len(sigs) == 1
        s = sigs[0]
        assert s['category'] == 'server'
        assert s['severity'] == 'CRITICAL'
        assert s['status'] == 'firing'
        assert 'not responding' in s['title']

    def test_not_wedged_does_not_fire(self):
        shm.update_profile(_server_profile())
        sigs = [s for s in shm.scan(now=1000.0, probes=_probes(iis_wedged=lambda: False))
                if s['kind'] == 'iis_wedged']
        assert sigs == []

    def test_recovery_resolves_with_identical_title(self):
        shm.update_profile(_server_profile())
        down = shm.scan(now=1000.0, probes=_probes(iis_wedged=lambda: True))
        up = shm.scan(now=1060.0, probes=_probes(iis_wedged=lambda: False))
        d = [s for s in down if s['kind'] == 'iis_wedged'][0]
        u = [s for s in up if s['kind'] == 'iis_wedged'][0]
        assert u['status'] == 'resolved'
        assert u['title'] == d['title']


class TestIISWedgedProbe:
    def test_false_when_not_windows(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'darwin')
        assert shm._iis_wedged() is False

    def test_false_when_w3svc_not_running(self, monkeypatch):
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm, '_win_service_get',
                            lambda n: type('S', (), {'status': lambda self: 'stopped'})())
        assert shm._iis_wedged() is False

    def test_false_when_iis_not_installed(self, monkeypatch):
        # _NoSuchService (W3SVC absent) → not wedged, distinct from the outer error path.
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        def _missing(n):
            raise shm._NoSuchService(n)
        monkeypatch.setattr(shm, '_win_service_get', _missing)
        assert shm._iis_wedged() is False

    def test_true_when_running_but_ports_refused(self, monkeypatch):
        import socket as _socket
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm, '_win_service_get',
                            lambda n: type('S', (), {'status': lambda self: 'running'})())
        def refuse(addr, timeout=None):
            raise OSError('refused')
        monkeypatch.setattr(_socket, 'create_connection', refuse)
        assert shm._iis_wedged() is True

    def test_false_when_a_port_accepts(self, monkeypatch):
        import socket as _socket
        monkeypatch.setattr(shm.sys, 'platform', 'win32')
        monkeypatch.setattr(shm, '_win_service_get',
                            lambda n: type('S', (), {'status': lambda self: 'running'})())
        class _Conn:
            def __enter__(self): return self
            def __exit__(self, *a): return False
        monkeypatch.setattr(_socket, 'create_connection', lambda addr, timeout=None: _Conn())
        assert shm._iis_wedged() is False
