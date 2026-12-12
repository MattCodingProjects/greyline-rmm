import sys
import types
from unittest.mock import patch, MagicMock
import pytest

# stub out psutil/socketio if imported at module load
sys.modules.setdefault('psutil', MagicMock())

import action_handler as ah


def _run_captured(calls):
    def fake_run(argv, **kwargs):
        calls.append((argv, kwargs))
        m = MagicMock()
        m.returncode = 0
        m.stdout = ''
        m.stderr = ''
        return m
    return fake_run


def _capture_argv(calls):
    """Stub for ah._run that records the argv it was handed."""
    def fake_run(argv, **kwargs):
        calls['argv'] = argv
        return {'status': 'success', 'stdout': '', 'stderr': '', 'exitCode': 0}
    return fake_run


def test_disk_usage_windows_reads_psutil_no_subprocess(monkeypatch):
    # On Windows disk_usage must NOT shell out: wmic is gone from modern Windows
    # and powershell.exe isn't reliably on a LocalSystem service's PATH (both
    # gave WinError 2 in live smoke tests). Read psutil in-process instead.
    fake_psutil = sys.modules['psutil']
    part = types.SimpleNamespace(device='C:\\', mountpoint='C:\\')
    usage = types.SimpleNamespace(
        total=500 * 1024**3, used=200 * 1024**3, free=300 * 1024**3, percent=40.0,
    )
    monkeypatch.setattr(fake_psutil, 'disk_partitions', lambda all=False: [part])
    monkeypatch.setattr(fake_psutil, 'disk_usage', lambda mp: usage)
    monkeypatch.setattr(ah, '_IS_WINDOWS', True)

    ran = {'subprocess': False}
    monkeypatch.setattr(ah, '_run', lambda *a, **k: ran.__setitem__('subprocess', True))

    r = ah._disk_usage({})
    assert ran['subprocess'] is False
    assert r['status'] == 'success'
    assert 'C:' in r['stdout'] and '40%' in r['stdout']


def test_disk_usage_non_windows_uses_df(monkeypatch):
    calls = {}
    monkeypatch.setattr(ah, '_IS_WINDOWS', False)
    monkeypatch.setattr(ah, '_run', _capture_argv(calls))
    ah._disk_usage({})
    assert calls['argv'] == ['df', '-h']


def test_kill_process_by_pid_uses_argv_not_shell(monkeypatch):
    calls = []
    monkeypatch.setattr(ah.subprocess, 'run', _run_captured(calls))
    ah.execute({'type': 'kill_process', 'payload': {'pid': 1234}, 'actionId': 'a'})
    argv, kwargs = calls[0]
    assert isinstance(argv, list)
    assert kwargs.get('shell', False) is False
    assert '1234' in argv


def test_kill_process_by_name_rejects_injection(monkeypatch):
    calls = []
    monkeypatch.setattr(ah.subprocess, 'run', _run_captured(calls))
    result = ah.execute({'type': 'kill_process', 'payload': {'name': 'bad; rm -rf /'}, 'actionId': 'a'})
    assert result['status'] == 'error'
    assert calls == []


def test_restart_service_uses_argv(monkeypatch):
    calls = []
    monkeypatch.setattr(ah.subprocess, 'run', _run_captured(calls))
    ah.execute({'type': 'restart_service', 'payload': {'name': 'com.apple.smbd'}, 'actionId': 'a'})
    for argv, kwargs in calls:
        assert isinstance(argv, list)
        assert kwargs.get('shell', False) is False


def test_run_command_is_rejected(monkeypatch):
    calls = []
    monkeypatch.setattr(ah.subprocess, 'run', _run_captured(calls))
    result = ah.execute({'type': 'run_command', 'payload': {'command': 'ls'}, 'actionId': 'a'})
    assert result['status'] == 'error'
    assert 'unsupported' in result.get('stderr', '').lower()
    assert calls == []


def test_restart_app_empty_string_returns_err(monkeypatch):
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    r = ah._restart_app({"app": ""})
    assert r["status"] == "error"
    assert "non-empty" in r["stderr"]


def test_restart_app_rejects_applescript_injection(monkeypatch):
    # Defense in depth: a quote/newline could break out of the AppleScript
    # string the macOS path interpolates the name into. Must be rejected
    # before any subprocess runs, regardless of upstream server validation.
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    called = []
    monkeypatch.setattr(ah, "_run", lambda *a, **k: called.append(a) or ah._ok())
    r = ah._restart_app({"app": 'Foo" to quit\ntell application "Finder" to empty trash'})
    assert r["status"] == "error"
    assert called == []  # no command was executed


def test_restart_app_unregistered_app_macos_uses_derived_fallback(monkeypatch):
    """Apps not in the registry (e.g., WhatsApp, Notion) should still work
    on Mac via the derived-metadata fallback path.
    """
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_run", fake_run)
    monkeypatch.setattr(ah, "_process_is_running", lambda name: False)
    monkeypatch.setattr(ah._time, "sleep", lambda _: None)
    r = ah._restart_app({"app": "WhatsApp"})
    assert r["status"] == "success", r
    assert "fallback" in r["stdout"]
    quit_call = next(c for c in calls if c[0] == "osascript")
    assert "WhatsApp" in " ".join(quit_call)
    open_call = next(c for c in calls if c[0] == "open")
    assert open_call == ["open", "-a", "WhatsApp"]


def test_restart_app_unregistered_app_windows_skips_relaunch(monkeypatch):
    """Apps not in the registry on Windows: no launch path, so the handler
    terminates the process and tells the user to relaunch manually.
    """
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Windows")
    monkeypatch.setattr(ah, "_run", fake_run)
    monkeypatch.setattr(ah, "_process_is_running", lambda name: False)
    monkeypatch.setattr(ah._time, "sleep", lambda _: None)
    r = ah._restart_app({"app": "Notion"})
    assert r["status"] == "success", r
    assert "relaunch manually" in r["stdout"]
    taskkill = next(c for c in calls if c[0] == "taskkill")
    assert taskkill == ["taskkill", "/IM", "Notion.exe"]
    # No relaunch attempted (no PowerShell Start-Process call)
    assert not any(c[0] == "powershell" for c in calls)


def test_restart_app_with_relaunch_false_does_not_reopen(monkeypatch):
    """When the user says 'close X' (relaunch=false), the handler quits the
    app and stops — does NOT call open -a to relaunch.
    """
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_run", fake_run)
    monkeypatch.setattr(ah, "_process_is_running", lambda name: False)
    monkeypatch.setattr(ah._time, "sleep", lambda _: None)
    r = ah._restart_app({"app": "WhatsApp", "relaunch": False})
    assert r["status"] == "success", r
    assert "closed" in r["stdout"]
    # AppleScript quit fired, but no `open -a` to relaunch
    assert any(c[0] == "osascript" for c in calls)
    assert not any(c[0] == "open" for c in calls)


def test_restart_app_strips_exe_suffix_on_derived_name(monkeypatch):
    """User passes 'notepad.exe' — we strip .exe so the displayed name is
    'notepad' and the process_name on Win is 'notepad.exe' (not '.exe.exe').
    """
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Windows")
    monkeypatch.setattr(ah, "_run", fake_run)
    monkeypatch.setattr(ah, "_process_is_running", lambda name: False)
    monkeypatch.setattr(ah._time, "sleep", lambda _: None)
    r = ah._restart_app({"app": "notepad.exe"})
    assert r["status"] == "success", r
    taskkill = next(c for c in calls if c[0] == "taskkill")
    assert taskkill == ["taskkill", "/IM", "notepad.exe"]


def test_restart_app_macos_runs_osascript_quit_then_relaunch(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_run", fake_run)
    # Skip the "is app still running" check so we don't actually pkill
    monkeypatch.setattr(ah, "_process_is_running", lambda name: False)
    monkeypatch.setattr(ah._time, "sleep", lambda _: None)
    r = ah._restart_app({"app": "chrome"})
    assert r["status"] == "success", r
    quit_call = next(c for c in calls if "osascript" in c[0])
    assert "quit" in " ".join(quit_call)
    open_call = next(c for c in calls if c[0] == "open")
    assert "-a" in open_call
    assert "Google Chrome" in " ".join(open_call)


def test_restart_app_windows_runs_taskkill_then_start(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Windows")
    monkeypatch.setattr(ah, "_run", fake_run)
    monkeypatch.setattr(ah, "_process_is_running", lambda name: False)
    monkeypatch.setattr(ah._time, "sleep", lambda _: None)
    r = ah._restart_app({"app": "chrome"})
    assert r["status"] == "success", r
    taskkill = next(c for c in calls if c[0] == "taskkill")
    assert "/IM" in taskkill and "chrome.exe" in taskkill
    # Should NOT use /F on the graceful try
    assert "/F" not in calls[0]


def test_clear_app_cache_refuses_when_app_running(monkeypatch):
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_process_is_running", lambda name: True)
    r = ah._clear_app_cache({"app": "teams"})
    assert r["status"] == "error"
    assert "app_running" in r["stderr"]


def test_clear_app_cache_macos_rm_rfs_each_cache_path(monkeypatch, tmp_path):
    # Build a fake cache dir
    fake_cache = tmp_path / "fake_cache"
    fake_cache.mkdir()
    (fake_cache / "junk").write_text("xxx")

    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_process_is_running", lambda name: False)

    # Patch the chrome entry's cache_paths to our tmp_path so we don't
    # touch the real ~/Library
    from app_registry import APP_REGISTRY
    # KnownApp is frozen; we patch the inner dict via object.__setattr__ trick
    # (frozen=True blocks __setattr__ but the dict objects inside are mutable
    # in the sense that they're attribute references; the SAFEST approach is
    # to monkey-patch the get_app function for this test).
    original = APP_REGISTRY["chrome"].cache_paths["darwin"]
    fake_app = type(APP_REGISTRY["chrome"])(
        key="chrome",
        display_name=APP_REGISTRY["chrome"].display_name,
        process_name=APP_REGISTRY["chrome"].process_name,
        launch_path=APP_REGISTRY["chrome"].launch_path,
        cache_paths={"darwin": [str(fake_cache)], "win32": APP_REGISTRY["chrome"].cache_paths["win32"]},
        package_manager=APP_REGISTRY["chrome"].package_manager,
    )
    monkeypatch.setattr(ah, "get_app", lambda key: fake_app if key == "chrome" else (_ for _ in ()).throw(KeyError(key)))

    r = ah._clear_app_cache({"app": "chrome"})
    assert r["status"] == "success", r
    assert not fake_cache.exists() or not any(fake_cache.iterdir())


def test_clear_app_cache_unknown_app(monkeypatch):
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    r = ah._clear_app_cache({"app": "no-such-app"})
    assert r["status"] == "error"
    assert "unknown_app" in r["stderr"]


def test_update_app_macos_runs_brew_outdated_then_upgrade(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        if argv[:3] == ["brew", "outdated", "--cask"]:
            return {"status": "success", "stdout": "google-chrome (1.0) < 2.0\n", "stderr": "", "exitCode": 0}
        if argv[:3] == ["brew", "upgrade", "--cask"]:
            return {"status": "success", "stdout": "upgrading google-chrome to 2.0\n", "stderr": "", "exitCode": 0}
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._update_app({"app": "chrome"})
    assert r["status"] == "success", r
    assert "upgraded" in r["stdout"] or "Upgrading" in r["stdout"]


def test_update_app_already_current_short_circuits(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        if argv[:3] == ["brew", "outdated", "--cask"]:
            return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}  # empty = up-to-date
        return {"status": "error", "stdout": "", "stderr": "should not run upgrade", "exitCode": 1}
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._update_app({"app": "chrome"})
    assert r["status"] == "success"
    assert "already_current" in r["stdout"]
    assert not any(c[:3] == ["brew", "upgrade", "--cask"] for c in calls)


def test_update_app_unknown_app(monkeypatch):
    # Unregistered apps on macOS now fall through to brew/mas; if neither
    # manages it we get no_updater (not unknown_app) — still an error.
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, '_run', lambda argv, **kw: {'status': 'error', 'stdout': '', 'stderr': 'No available cask', 'exitCode': 1})
    r = ah._update_app({"app": "no-such-app"})
    assert r["status"] == "error"
    assert "no_updater" in r["stderr"]


def test_empty_trash_macos_uses_osascript_finder(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        if argv[0] == "osascript":
            return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
        if argv[0] == "df":
            return {"status": "success", "stdout": "Filesystem  1024-blocks  Used  Available Capacity\n/dev/disk1 100000 50000 50000 50%\n", "stderr": "", "exitCode": 0}
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._empty_trash({})
    assert r["status"] == "success", r
    finder = next(c for c in calls if c[0] == "osascript")
    assert "Finder" in " ".join(finder)
    assert "empty" in " ".join(finder).lower()


def test_empty_trash_windows_uses_clear_recyclebin(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Windows")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._empty_trash({})
    assert r["status"] == "success"
    ps = next(c for c in calls if c[0] == "powershell")
    assert "Clear-RecycleBin" in " ".join(ps)
    assert "-Force" in " ".join(ps)


def test_empty_trash_macos_handles_df_failure(monkeypatch):
    """If df fails, we still report success (osascript already ran) without
    crashing on .splitlines()[-1]."""
    def fake_run(argv, timeout=55):
        if argv[0] == "df":
            return {"status": "error", "stdout": "", "stderr": "df: command not found", "exitCode": 1}
        if argv[0] == "osascript":
            return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._empty_trash({})
    assert r["status"] == "success", r
    assert "df unavailable" in r["stdout"]


def test_clear_system_caches_macos_runs_find_with_atime_filter(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._clear_system_caches({})
    assert r["status"] == "success", r
    find = next(c for c in calls if c[0] == "find")
    assert "Library/Caches" in " ".join(find)
    assert "-atime" in find
    assert "+7" in find


def test_clear_system_caches_windows_clears_temp_dirs(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Windows")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._clear_system_caches({})
    assert r["status"] == "success"
    dels = [c for c in calls if c[0] == "cmd"]
    assert len(dels) >= 2


def test_reset_printing_system_macos_sudo_killalls(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "ok", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._reset_printing_system({})
    assert r["status"] == "success", r
    flat = [" ".join(c) for c in calls]
    assert any("/usr/bin/cancel -a" in s for s in flat), flat
    assert any("sudo -n /usr/bin/killall -HUP cupsd" in s for s in flat), flat


def test_reset_printing_system_windows_stops_and_starts_spooler(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Windows")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._reset_printing_system({})
    assert r["status"] == "success"
    flat = [" ".join(c) for c in calls]
    assert any("net stop spooler" in s for s in flat)
    assert any("net start spooler" in s for s in flat)


def test_restart_audio_macos_sudo_killalls_coreaudiod(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._restart_audio({})
    assert r["status"] == "success"
    assert any("sudo -n /usr/bin/killall coreaudiod" in " ".join(c) for c in calls)


def test_restart_audio_windows_stops_and_starts_audiosrv(monkeypatch):
    calls = []
    def fake_run(argv, timeout=55):
        calls.append(list(argv))
        return {"status": "success", "stdout": "", "stderr": "", "exitCode": 0}
    monkeypatch.setattr(ah.platform, "system", lambda: "Windows")
    monkeypatch.setattr(ah, "_run", fake_run)
    r = ah._restart_audio({})
    assert r["status"] == "success"
    flat = [" ".join(c) for c in calls]
    assert any("net stop audiosrv" in s for s in flat)
    assert any("net start audiosrv" in s for s in flat)


def test_list_installed_apps_returns_success_with_json_stdout(monkeypatch):
    import json
    fake_apps = [
        {'name': 'Chrome', 'version': '124.0', 'outdated': False, 'latestVersion': None},
    ]
    monkeypatch.setattr('inventory.scan_installed_apps', lambda: fake_apps)
    result = ah._list_installed_apps({})
    assert result['status'] == 'success'
    assert result['exitCode'] == 0
    parsed = json.loads(result['stdout'])
    assert parsed == fake_apps


def test_list_installed_apps_returns_error_on_scan_exception(monkeypatch):
    def boom():
        raise RuntimeError('scan failed')
    monkeypatch.setattr('inventory.scan_installed_apps', boom)
    result = ah._list_installed_apps({})
    assert result['status'] == 'error'
    assert 'scan failed' in result['stderr']


def _run_responder(responses):
    """Return a fake _run that yields queued responses in order, recording argv."""
    calls = []
    seq = list(responses)
    def fake_run(argv, **kwargs):
        calls.append(argv)
        return seq.pop(0) if seq else {'status': 'success', 'stdout': '', 'stderr': '', 'exitCode': 0}
    fake_run.calls = calls
    return fake_run


def test_update_app_windows_uses_winget_id(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Windows')
    fake = _run_responder([
        {'status': 'success', 'stdout': 'Google.Chrome 1.0 2.0', 'stderr': '', 'exitCode': 0},
        {'status': 'success', 'stdout': 'Successfully installed', 'stderr': '', 'exitCode': 0},
    ])
    monkeypatch.setattr(ah, '_run', fake)
    res = ah._update_app({'app': 'Google.Chrome'})
    assert res['status'] == 'success'
    assert fake.calls[1][:4] == ['winget', 'upgrade', '--id', 'Google.Chrome']
    assert '--silent' in fake.calls[1]


def test_update_app_windows_already_current(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Windows')
    fake = _run_responder([
        {'status': 'success', 'stdout': 'No applicable upgrade found', 'stderr': '', 'exitCode': 0},
    ])
    monkeypatch.setattr(ah, '_run', fake)
    res = ah._update_app({'app': 'Google.Chrome'})
    assert res['status'] == 'success'
    assert 'already_current' in res['stdout']
    assert len(fake.calls) == 1


def test_update_app_macos_brew_cask(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Darwin')
    fake = _run_responder([
        {'status': 'success', 'stdout': 'google-chrome', 'stderr': '', 'exitCode': 0},
        {'status': 'success', 'stdout': 'upgraded', 'stderr': '', 'exitCode': 0},
    ])
    monkeypatch.setattr(ah, '_run', fake)
    res = ah._update_app({'app': 'google-chrome'})
    assert res['status'] == 'success'
    assert fake.calls[1] == ['brew', 'upgrade', '--cask', 'google-chrome']


def test_update_app_macos_appstore_id_uses_mas(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Darwin')
    fake = _run_responder([
        {'status': 'error', 'stdout': '', 'stderr': 'No available cask', 'exitCode': 1},
        {'status': 'success', 'stdout': 'Upgraded', 'stderr': '', 'exitCode': 0},
    ])
    monkeypatch.setattr(ah, '_run', fake)
    res = ah._update_app({'app': '409183694'})
    assert res['status'] == 'success'
    assert fake.calls[1] == ['mas', 'upgrade', '409183694']


def test_update_app_macos_no_updater(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Darwin')
    fake = _run_responder([
        {'status': 'error', 'stdout': '', 'stderr': 'No available cask', 'exitCode': 1},
    ])
    monkeypatch.setattr(ah, '_run', fake)
    res = ah._update_app({'app': 'SomeDraggedApp'})
    assert res['status'] == 'error'
    assert 'no_updater' in res['stderr']


def test_update_app_rejects_injection(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Windows')
    called = {'ran': False}
    monkeypatch.setattr(ah, '_run', lambda *a, **k: called.__setitem__('ran', True) or {'exitCode': 0, 'stdout': '', 'stderr': '', 'status': 'success'})
    res = ah._update_app({'app': 'Chrome; rm -rf /'})
    assert res['status'] == 'error'
    assert called['ran'] is False


def test_update_all_windows_winget_all(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Windows')
    fake = _run_responder([{'status': 'success', 'stdout': 'Upgraded 3 packages', 'stderr': '', 'exitCode': 0}])
    monkeypatch.setattr(ah, '_run', fake)
    res = ah._update_all({})
    assert res['status'] == 'success'
    assert fake.calls[0][:3] == ['winget', 'upgrade', '--all']
    assert '--silent' in fake.calls[0]


def test_update_all_macos_brew_then_mas(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Darwin')
    fake = _run_responder([
        {'status': 'success', 'stdout': 'brew upgraded', 'stderr': '', 'exitCode': 0},
        {'status': 'success', 'stdout': 'mas upgraded', 'stderr': '', 'exitCode': 0},
    ])
    monkeypatch.setattr(ah, '_run', fake)
    res = ah._update_all({})
    assert res['status'] == 'success'
    assert fake.calls[0] == ['brew', 'upgrade']
    assert fake.calls[1] == ['mas', 'upgrade']
    assert 'brew upgraded' in res['stdout']


def test_update_all_registered_in_handlers():
    assert 'update_all' in ah._HANDLERS
    assert ah._HANDLERS['update_all'] is ah._update_all


def test_update_app_macos_slugifies_display_name(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Darwin')
    fake = _run_responder([
        {'status': 'success', 'stdout': 'google-chrome', 'stderr': '', 'exitCode': 0},
        {'status': 'success', 'stdout': 'upgraded', 'stderr': '', 'exitCode': 0},
    ])
    monkeypatch.setattr(ah, '_run', fake)
    res = ah._update_app({'app': 'Google Chrome'})
    assert res['status'] == 'success'
    assert fake.calls[0] == ['brew', 'outdated', '--cask', 'google-chrome']


def test_update_app_windows_name_falls_back_to_name_flag(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Windows')
    fake = _run_responder([
        {'status': 'success', 'stdout': 'Zoom available', 'stderr': '', 'exitCode': 0},
        {'status': 'success', 'stdout': 'installed', 'stderr': '', 'exitCode': 0},
    ])
    monkeypatch.setattr(ah, '_run', fake)
    res = ah._update_app({'app': 'Zoom'})
    assert res['status'] == 'success'
    assert '--name' in fake.calls[0] and 'Zoom' in fake.calls[0]
    assert '--id' not in fake.calls[0]


def test_update_app_windows_dotted_id_uses_id(monkeypatch):
    monkeypatch.setattr(ah.platform, 'system', lambda: 'Windows')
    fake = _run_responder([
        {'status': 'success', 'stdout': 'Zoom.Zoom available', 'stderr': '', 'exitCode': 0},
        {'status': 'success', 'stdout': 'installed', 'stderr': '', 'exitCode': 0},
    ])
    monkeypatch.setattr(ah, '_run', fake)
    res = ah._update_app({'app': 'Zoom.Zoom'})
    assert res['status'] == 'success'
    assert fake.calls[0][:4] == ['winget', 'upgrade', '--id', 'Zoom.Zoom']


def test_diagnose_dispatches_to_diagnose_run(monkeypatch):
    import diagnose as dg
    monkeypatch.setattr(dg, 'run', lambda focus, app=None: {'focus': focus, 'app': app, 'evidence': {}})
    res = ah._diagnose({'focus': 'performance'})
    assert res['status'] == 'success'
    import json
    body = json.loads(res['stdout'])
    assert body['focus'] == 'performance'


def test_diagnose_rejects_bad_focus():
    res = ah._diagnose({'focus': 'banana'})
    assert res['status'] == 'error'
    assert 'focus' in res['stderr']


def test_diagnose_app_crash_requires_app():
    res = ah._diagnose({'focus': 'app_crash'})
    assert res['status'] == 'error'
    assert 'app' in res['stderr']


def test_diagnose_registered():
    assert ah._HANDLERS['diagnose'] is ah._diagnose


def test_execute_routes_new_server_actions(monkeypatch):
    # Each new type must be reachable through execute() (registered in _HANDLERS).
    for t in ['server_diagnostics', 'disk_cleanup', 'restart_service_tree',
              'recycle_app_pool', 'iisreset']:
        assert t in ah._HANDLERS, f"{t} not registered"

    # And execute() dispatches to the handler (server_diagnostics is safe to call).
    monkeypatch.setattr(ah, '_IS_WINDOWS', False)
    import sys
    fake_psutil = sys.modules['psutil']
    monkeypatch.setattr(fake_psutil, 'disk_partitions', lambda all=False: [], raising=False)
    r = ah.execute({'type': 'server_diagnostics', 'payload': {'report': 'disk'}})
    assert r['status'] == 'success'
