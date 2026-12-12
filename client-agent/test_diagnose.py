import types
import diagnose as dg


def test_safe_degrades_to_none_and_note_on_failure():
    notes = []
    def boom():
        raise RuntimeError('nope')
    val = dg._safe(notes, 'thing', boom)
    assert val is None
    assert any('thing' in n and 'unavailable' in n for n in notes)


def test_safe_returns_value_on_success():
    notes = []
    assert dg._safe(notes, 'x', lambda: 42) == 42
    assert notes == []


def test_run_unknown_focus_returns_not_available_bundle():
    bundle = dg.run('banana')
    assert bundle['focus'] == 'banana'
    assert 'not yet available' in bundle['summary']
    assert bundle['evidence'] == {}
    assert 'os' in bundle and 'collectedAt' in bundle


def test_run_performance_returns_well_formed_bundle(monkeypatch):
    monkeypatch.setattr(dg, '_performance', lambda notes: {'cpuPercent': 12.0})
    bundle = dg.run('performance')
    assert bundle['focus'] == 'performance'
    assert bundle['evidence'] == {'cpuPercent': 12.0}
    assert isinstance(bundle['collectedAt'], int)
    assert isinstance(bundle['notes'], list)
    assert isinstance(bundle['summary'], str)


def test_performance_gathers_core_metrics(monkeypatch):
    monkeypatch.setattr(dg, '_top_processes', lambda n=8, by='cpu':
                        [{'pid': 1, 'name': 'OneDrive', 'cpu': 95.0, 'ramMb': 800.0}])
    monkeypatch.setattr(dg, '_uptime_seconds', lambda: 9 * 86400)  # 9 days
    monkeypatch.setattr(dg, '_recent_installs', lambda: [])
    monkeypatch.setattr(dg, '_startup_items', lambda: ['OneDrive'])
    fake_vm = type('VM', (), {'percent': 40.0})()
    fake_sw = type('SW', (), {'percent': 10.0})()
    monkeypatch.setattr(dg.psutil, 'cpu_percent', lambda interval=None: 73.0)
    monkeypatch.setattr(dg.psutil, 'virtual_memory', lambda: fake_vm)
    monkeypatch.setattr(dg.psutil, 'swap_memory', lambda: fake_sw)
    notes = []
    ev = dg._performance(notes)
    assert ev['cpuPercent'] == 73.0
    assert ev['ramPercent'] == 40.0
    assert ev['swapPercent'] == 10.0
    assert ev['topByCpu'][0]['name'] == 'OneDrive'
    assert ev['rebootSuggested'] is True            # uptime > 7 days
    assert ev['startupItems'] == ['OneDrive']


def test_performance_failing_probe_degrades(monkeypatch):
    monkeypatch.setattr(dg, '_top_processes', lambda n=8, by='cpu': [])
    monkeypatch.setattr(dg, '_uptime_seconds', lambda: 100)
    def boom():
        raise OSError('denied')
    monkeypatch.setattr(dg, '_startup_items', boom)
    monkeypatch.setattr(dg, '_recent_installs', lambda: [])
    monkeypatch.setattr(dg.psutil, 'cpu_percent', lambda interval=None: 5.0)
    monkeypatch.setattr(dg.psutil, 'virtual_memory', lambda: type('VM', (), {'percent': 9.0})())
    monkeypatch.setattr(dg.psutil, 'swap_memory', lambda: type('SW', (), {'percent': 0.0})())
    notes = []
    ev = dg._performance(notes)
    assert ev['startupItems'] is None               # degraded
    assert any('startupItems' in n for n in notes)
    assert ev['rebootSuggested'] is False


def test_general_gathers_snapshot(monkeypatch):
    monkeypatch.setattr(dg, '_top_processes', lambda n=8, by='cpu':
                        [{'pid': 1, 'name': 'kernel_task', 'cpu': 12.0, 'ramMb': 100.0}])
    monkeypatch.setattr(dg, '_uptime_seconds', lambda: 2 * 86400)
    monkeypatch.setattr(dg, '_recent_crashes', lambda: {'count': 2, 'apps': ['Teams', 'Outlook']})
    monkeypatch.setattr(dg, '_stopped_services', lambda: ['CupsService'])
    monkeypatch.setattr(dg, '_security_snapshot', lambda: {'firewall': 'on', 'updatesPending': 3})
    fake_disk = type('D', (), {'percent': 88.0, 'free': 50 * 1024**3})()
    monkeypatch.setattr(dg.psutil, 'disk_usage', lambda p: fake_disk)
    notes = []
    ev = dg._general(notes)
    assert ev['topByCpu'][0]['name'] == 'kernel_task'
    assert ev['diskPercent'] == 88.0
    assert ev['diskFreeGb'] == 50.0
    assert ev['recentCrashes']['count'] == 2
    assert ev['stoppedServices'] == ['CupsService']
    assert ev['security']['updatesPending'] == 3
    assert ev['rebootSuggested'] is False           # 2 days


def test_general_failing_security_probe_degrades(monkeypatch):
    monkeypatch.setattr(dg, '_top_processes', lambda n=8, by='cpu': [])
    monkeypatch.setattr(dg, '_uptime_seconds', lambda: 100)
    monkeypatch.setattr(dg, '_recent_crashes', lambda: {'count': 0, 'apps': []})
    monkeypatch.setattr(dg, '_stopped_services', lambda: [])
    def boom():
        raise RuntimeError('x')
    monkeypatch.setattr(dg, '_security_snapshot', boom)
    monkeypatch.setattr(dg.psutil, 'disk_usage', lambda p: type('D', (), {'percent': 10.0, 'free': 9*1024**3})())
    notes = []
    ev = dg._general(notes)
    assert ev['security'] is None
    assert any('security' in n for n in notes)


# --- Stage 2, Task 1: startup-items expansion ---

def test_startup_items_macos_merges_login_items_and_launchagents(monkeypatch):
    def fake_run(argv, timeout=20):
        if argv[0] == 'osascript':
            return (0, 'Dropbox, OneDrive', '')
        if argv[0] == 'bash':  # ls ~/Library/LaunchAgents/*.plist
            return (0, '/Users/x/Library/LaunchAgents/com.foo.plist\n'
                       '/Users/x/Library/LaunchAgents/com.bar.plist\n', '')
        return (1, '', '')
    monkeypatch.setattr(dg, '_IS_WIN', False)
    monkeypatch.setattr(dg, '_run', fake_run)
    items = dg._startup_items()
    assert 'Dropbox' in items and 'OneDrive' in items
    assert 'com.foo' in items and 'com.bar' in items


def test_startup_items_windows_merges_run_keys_and_startup_folder(monkeypatch):
    def fake_run(argv, timeout=20):
        if argv[0] == 'reg':  # reg query HKCU/HKLM ...Run
            hive = argv[2]
            if 'HKCU' in hive:
                return (0, 'HKEY_CURRENT_USER\\...\\Run\n'
                           '    OneDrive    REG_SZ    C:\\OneDrive.exe\n', '')
            return (0, 'HKEY_LOCAL_MACHINE\\...\\Run\n'
                       '    SecurityHealth    REG_EXPAND_SZ    C:\\sec.exe\n', '')
        if argv[0] == 'powershell':  # Startup folder listing
            return (0, 'Steam.lnk\nOneDrive.lnk\n', '')
        return (1, '', '')
    monkeypatch.setattr(dg, '_IS_WIN', True)
    monkeypatch.setattr(dg, '_run', fake_run)
    items = dg._startup_items()
    assert 'OneDrive' in items and 'SecurityHealth' in items
    assert 'Steam.lnk' in items
    assert items.count('OneDrive') == 1  # deduped across HKCU + Startup-folder


def test_startup_items_degrades_to_empty_on_all_failures(monkeypatch):
    monkeypatch.setattr(dg, '_IS_WIN', False)
    monkeypatch.setattr(dg, '_run', lambda argv, timeout=20: (1, '', 'err'))
    assert dg._startup_items() == []


# --- Stage 2, Task 2: network focus ---

def test_ping_parses_macos_output(monkeypatch):
    sample = ("PING 8.8.8.8: 56 data bytes\n"
              "64 bytes from 8.8.8.8: icmp_seq=0 ttl=117 time=12.3 ms\n"
              "--- 8.8.8.8 ping statistics ---\n"
              "3 packets transmitted, 3 packets received, 0.0% packet loss\n"
              "round-trip min/avg/max/stddev = 11.1/12.3/14.0/1.0 ms\n")
    monkeypatch.setattr(dg, '_IS_WIN', False)
    monkeypatch.setattr(dg, '_run', lambda argv, timeout=12: (0, sample, ''))
    r = dg._ping('8.8.8.8')
    assert r['reachable'] is True
    assert r['lossPct'] == 0.0
    assert r['avgMs'] == 12.3


def test_ping_parses_windows_output(monkeypatch):
    sample = ("Pinging 8.8.8.8 with 32 bytes of data:\n"
              "Reply from 8.8.8.8: bytes=32 time=13ms TTL=117\n"
              "Ping statistics for 8.8.8.8:\n"
              "    Packets: Sent = 3, Received = 3, Lost = 0 (0% loss),\n"
              "    Minimum = 11ms, Maximum = 15ms, Average = 13ms\n")
    monkeypatch.setattr(dg, '_IS_WIN', True)
    monkeypatch.setattr(dg, '_run', lambda argv, timeout=12: (0, sample, ''))
    r = dg._ping('8.8.8.8')
    assert r['reachable'] is True
    assert r['lossPct'] == 0.0
    assert r['avgMs'] == 13.0


def test_ping_unreachable_on_nonzero_exit(monkeypatch):
    monkeypatch.setattr(dg, '_run', lambda argv, timeout=12: (2, '', 'no route'))
    r = dg._ping('10.255.255.1')
    assert r['reachable'] is False


def test_network_gathers_snapshot(monkeypatch):
    monkeypatch.setattr(dg, '_interfaces', lambda: [{'name': 'en0', 'up': True, 'ipv4': '192.168.1.5'}])
    monkeypatch.setattr(dg, '_default_gateway', lambda: '192.168.1.1')
    monkeypatch.setattr(dg, '_ping', lambda host, count=3: {'reachable': True, 'avgMs': 5.0, 'lossPct': 0.0})
    monkeypatch.setattr(dg, '_dns_resolves', lambda: {'host': 'cloudflare.com', 'resolved': True, 'addresses': ['1.1.1.1']})
    monkeypatch.setattr(dg, '_recent_net_changes', lambda: {'currentWifi': 'HomeWifi', 'note': 'x'})
    notes = []
    ev = dg._network(notes)
    assert ev['interfaces'][0]['name'] == 'en0'
    assert ev['defaultGateway'] == '192.168.1.1'
    assert ev['gatewayReachable'] is True
    assert ev['dnsResolves']['resolved'] is True
    assert ev['externalPing']['avgMs'] == 5.0


def test_network_no_gateway_marks_unreachable(monkeypatch):
    monkeypatch.setattr(dg, '_interfaces', lambda: [])
    monkeypatch.setattr(dg, '_default_gateway', lambda: None)
    monkeypatch.setattr(dg, '_ping', lambda host, count=3: {'reachable': True, 'avgMs': 1.0, 'lossPct': 0.0})
    monkeypatch.setattr(dg, '_dns_resolves', lambda: {'host': 'x', 'resolved': False, 'addresses': []})
    monkeypatch.setattr(dg, '_recent_net_changes', lambda: {'currentWifi': None, 'note': 'x'})
    notes = []
    ev = dg._network(notes)
    assert ev['defaultGateway'] is None
    assert ev['gatewayReachable'] is False


def test_run_network_returns_well_formed_bundle(monkeypatch):
    monkeypatch.setattr(dg, '_network', lambda notes: {'gatewayReachable': True})
    bundle = dg.run('network')
    assert bundle['focus'] == 'network'
    assert bundle['evidence']['gatewayReachable'] is True
    assert 'not yet available' not in bundle['summary']


# --- Stage 2, Task 3: app_crash focus ---

def test_app_crash_gathers_evidence(monkeypatch):
    monkeypatch.setattr(dg, '_app_running', lambda app: {'running': True, 'processes': [{'pid': 9, 'name': 'Zoom'}]})
    monkeypatch.setattr(dg, '_crash_reports', lambda app: {'count': 2, 'recent': ['Zoom-2026.ips']})
    monkeypatch.setattr(dg, '_app_version_status', lambda app: {'version': '5.1', 'outdated': True, 'latestVersion': '6.0'})
    monkeypatch.setattr(dg, '_recent_errors', lambda app: ['Zoom error line'])
    monkeypatch.setattr(dg.psutil, 'disk_usage', lambda p: type('D', (), {'free': 20 * 1024**3})())
    notes = []
    ev = dg._app_crash('Zoom', notes)
    assert ev['appRunning']['running'] is True
    assert ev['crashReports']['count'] == 2
    assert ev['appVersion']['outdated'] is True
    assert ev['diskFreeGb'] == 20.0
    assert ev['recentErrors'] == ['Zoom error line']


def test_app_crash_failing_probe_degrades(monkeypatch):
    monkeypatch.setattr(dg, '_app_running', lambda app: {'running': False, 'processes': []})
    def boom(app):
        raise OSError('log denied')
    monkeypatch.setattr(dg, '_crash_reports', boom)
    monkeypatch.setattr(dg, '_app_version_status', lambda app: {'version': None, 'outdated': None, 'latestVersion': None})
    monkeypatch.setattr(dg, '_recent_errors', lambda app: [])
    monkeypatch.setattr(dg.psutil, 'disk_usage', lambda p: type('D', (), {'free': 5 * 1024**3})())
    notes = []
    ev = dg._app_crash('Teams', notes)
    assert ev['crashReports'] is None
    assert any('crashReports' in n for n in notes)


def test_app_version_status_matches_inventory(monkeypatch):
    import inventory
    monkeypatch.setattr(inventory, 'scan_installed_apps',
                        lambda: [{'name': 'Zoom', 'version': '5.1', 'outdated': True, 'latestVersion': '6.0'}])
    s = dg._app_version_status('zoom')
    assert s['version'] == '5.1'
    assert s['outdated'] is True
    assert s['latestVersion'] == '6.0'


def test_app_version_status_not_found(monkeypatch):
    import inventory
    monkeypatch.setattr(inventory, 'scan_installed_apps', lambda: [{'name': 'Slack', 'version': '1'}])
    s = dg._app_version_status('NotThere')
    assert s['version'] is None
    assert 'not found' in (s.get('note') or '')


def test_run_app_crash_requires_app_degrades(monkeypatch):
    bundle = dg.run('app_crash', app=None)
    assert bundle['focus'] == 'app_crash'
    assert bundle['evidence'] == {}
    assert any('requires an app' in n for n in bundle['notes'])


def test_run_app_crash_dispatches_with_app(monkeypatch):
    monkeypatch.setattr(dg, '_app_crash', lambda app, notes: {'appRunning': {'running': True}})
    bundle = dg.run('app_crash', app='Zoom')
    assert bundle['focus'] == 'app_crash'
    assert bundle['evidence']['appRunning']['running'] is True
    assert 'not yet available' not in bundle['summary']


# --- Stage 2, code-review fixes ---

def test_dns_resolves_does_not_mutate_global_socket_timeout(monkeypatch):
    import socket as _sock
    before = _sock.getdefaulttimeout()
    monkeypatch.setattr(dg.socket, 'getaddrinfo',
                        lambda host, port: [(2, 1, 6, '', ('1.1.1.1', 0))])
    r = dg._dns_resolves('cloudflare.com')
    assert r['resolved'] is True
    assert r['addresses'] == ['1.1.1.1']
    assert _sock.getdefaulttimeout() == before  # no global side-effect


def test_dns_resolves_returns_false_on_error(monkeypatch):
    def boom(host, port):
        raise OSError('no dns')
    monkeypatch.setattr(dg.socket, 'getaddrinfo', boom)
    r = dg._dns_resolves('x')
    assert r['resolved'] is False
    assert r['addresses'] == []


def test_default_gateway_treats_zero_address_as_none(monkeypatch):
    monkeypatch.setattr(dg, '_IS_WIN', True)
    monkeypatch.setattr(dg, '_run', lambda argv, timeout=20: (0, '0.0.0.0\n', ''))
    assert dg._default_gateway() is None


def test_startup_items_windows_value_name_with_reg_substring(monkeypatch):
    def fake_run(argv, timeout=20):
        if argv[0] == 'reg' and 'HKCU' in argv[2]:
            return (0, 'HKEY_CURRENT_USER\\...\\Run\n'
                       '    MyREG_App    REG_SZ    C:\\app.exe\n', '')
        return (1, '', '')
    monkeypatch.setattr(dg, '_IS_WIN', True)
    monkeypatch.setattr(dg, '_run', fake_run)
    items = dg._startup_items()
    assert 'MyREG_App' in items


def test_dns_resolves_never_calls_global_setdefaulttimeout(monkeypatch):
    calls = []
    monkeypatch.setattr(dg.socket, 'setdefaulttimeout', lambda v: calls.append(v))
    monkeypatch.setattr(dg.socket, 'getaddrinfo',
                        lambda host, port: [(2, 1, 6, '', ('1.1.1.1', 0))])
    r = dg._dns_resolves('cloudflare.com')
    assert r['resolved'] is True
    assert calls == []  # fix: resolve bounded via a worker thread, no global mutation
