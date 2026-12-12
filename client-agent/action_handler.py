"""Execute remote actions dispatched from the server.

Every handler builds an argv list and calls subprocess.run with shell=False.
Inputs are validated against a strict character whitelist before use.
"""
import json
import platform
import re
import subprocess
import time
import time as _time
from functools import partial

try:
    from app_registry import APP_REGISTRY, get_app, KnownApp
except ImportError:  # pragma: no cover — agent always has the registry
    APP_REGISTRY = {}
    def get_app(_):
        raise KeyError("app_registry not available")
    class KnownApp:  # type: ignore
        ...

_IS_WINDOWS = platform.system().lower().startswith('win')
_IS_MACOS = platform.system().lower() == 'darwin'
_SAFE_NAME = re.compile(r'^[A-Za-z0-9._-]{1,64}$')
# Display name for restart_app — mirrors the server's APP_NAME validator. Enforced
# again here (defense in depth) because the name is interpolated into an AppleScript
# string on macOS; the agent runs privileged and must not trust upstream validation
# alone. No quotes / shell / AppleScript metacharacters can pass.
_APP_NAME = re.compile(r'^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$')
# Package identifier for update_app: winget ids ("Google.Chrome"), brew cask
# tokens ("google-chrome"), or App Store numeric ids. No shell metacharacters
# (and it's passed as an argv element, never via a shell).
_PKG_ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,127}$')
_UPDATE_TIMEOUT = 600  # updates can run for minutes


def _slugify(name: str) -> str:
    s = re.sub(r'\s+\d[\d.]*$', '', name.strip().lower())  # drop trailing version
    s = re.sub(r'[^a-z0-9]+', '-', s).strip('-')
    return s


def _ok(stdout='', stderr='', exit_code=0):
    return {'status': 'success' if exit_code == 0 else 'error',
            'stdout': stdout, 'stderr': stderr, 'exitCode': exit_code}


def _err(msg):
    return {'status': 'error', 'stdout': '', 'stderr': msg, 'exitCode': 1}


def _run(argv, timeout=55, env=None):
    import os as _os
    merged_env = {**_os.environ, **env} if env else None
    kwargs = {'capture_output': True, 'text': True, 'timeout': timeout, 'shell': False}
    if merged_env is not None:
        kwargs['env'] = merged_env
    if _IS_WINDOWS:
        kwargs['creationflags'] = 0x08000000  # CREATE_NO_WINDOW
    try:
        r = subprocess.run(argv, **kwargs)
        return _ok(r.stdout or '', r.stderr or '', r.returncode)
    except subprocess.TimeoutExpired:
        return _err(f'timeout after {timeout}s')
    except (FileNotFoundError, PermissionError) as e:
        return _err(f'command not found or not executable: {e}')


def _process_is_running(name: str) -> bool:
    """True if any process matching `name` is running.

    Mac uses pgrep, Windows uses tasklist. Linux returns False (not
    yet supported because no Wave-1 action targets Linux desktops).
    """
    import platform as _p
    sysname = _p.system()
    if sysname == "Darwin":
        r = _run(["pgrep", "-f", name])
        return r["exitCode"] == 0 and bool(r["stdout"].strip())
    if sysname == "Windows":
        r = _run(["tasklist", "/FI", f"IMAGENAME eq {name}", "/NH"])
        return name.lower() in r["stdout"].lower()
    return False


def _kill_process(payload):
    from containment import is_critical_process
    pid = payload.get('pid')
    name = payload.get('name')
    if pid is not None:
        if not isinstance(pid, int) or pid < 1:
            return _err('pid must be a positive integer')
        # Refuse to kill an OS-critical process even when targeted by PID
        # (best-effort name resolution — proceed if psutil/process is unavailable).
        try:
            import psutil
            pname = psutil.Process(pid).name()
            if is_critical_process(pname):
                return _err(f'refusing to kill OS-critical process (pid {pid}): {pname}')
        except Exception:
            pass
        argv = (['taskkill', '/F', '/PID', str(pid)] if _IS_WINDOWS
                else ['kill', '-9', str(pid)])
        return _run(argv)
    if isinstance(name, str) and _SAFE_NAME.match(name):
        # Never kill an OS-critical process or the agent itself, regardless of who
        # requested it (a charset-valid name like lsass.exe would otherwise crash
        # Windows). The denylist applies to every explicit kill path.
        if is_critical_process(name):
            return _err(f'refusing to kill OS-critical process: {name}')
        # killall does exact-name match by default; pkill substring-matches
        # (so `pkill chrome` would also hit `chrome-helper`). Mirrors the
        # _restart_app fix.
        argv = (['taskkill', '/F', '/IM', name] if _IS_WINDOWS
                else ['killall', '-9', '--', name])
        return _run(argv)
    return _err('pid or safe process name required')


def _restart_service(payload):
    name = payload.get('name')
    if not (isinstance(name, str) and _SAFE_NAME.match(name)):
        return _err('service name must match ^[A-Za-z0-9._-]{1,64}$')
    if _IS_WINDOWS:
        stop = _run(['sc.exe', 'stop', name])
        start = _run(['sc.exe', 'start', name])
        return _ok(
            (stop['stdout'] or '') + (start['stdout'] or ''),
            (stop['stderr'] or '') + (start['stderr'] or ''),
            start['exitCode'],
        )
    if _IS_MACOS:
        return _run(['launchctl', 'kickstart', '-k', f'system/{name}'])
    return _run(['systemctl', 'restart', name])


def _reboot(payload):
    delay = payload.get('delay', 0)
    if not isinstance(delay, int) or delay < 0 or delay > 3600:
        return _err('delay must be integer 0..3600')
    if _IS_WINDOWS:
        return _run(['shutdown', '/r', '/t', str(delay)])
    if _IS_MACOS:
        # AppleScript path retained from prior fix — does not require sudo.
        script = 'tell application "System Events" to restart'
        return _run(['osascript', '-e', script])
    return _run(['shutdown', '-r', f'+{max(1, delay // 60)}'])


def _list_processes(payload):
    if _IS_WINDOWS:
        return _run(['tasklist', '/FO', 'CSV', '/NH'])
    return _run(['ps', 'axo', 'pid,comm'])


def _disk_usage(payload):
    """Show free/used disk space. No sudo required."""
    if _IS_WINDOWS:
        # Read in-process via psutil rather than shelling out. wmic is gone from
        # modern Windows (11 24H2+ / Server 2025) and powershell.exe isn't
        # reliably on a LocalSystem service's PATH — both throw WinError 2.
        return _disk_usage_psutil()
    return _run(['df', '-h'])


def _disk_usage_psutil():
    import psutil
    def _gb(n):
        return f"{n / (1024 ** 3):.1f}G"
    rows = [f"{'Drive':<8}{'Size':<10}{'Used':<10}{'Free':<10}Use%"]
    for part in psutil.disk_partitions(all=False):
        try:
            u = psutil.disk_usage(part.mountpoint)
        except (PermissionError, OSError):
            continue  # e.g. an empty card reader / unreadable mount
        rows.append(
            f"{part.mountpoint:<8}{_gb(u.total):<10}{_gb(u.used):<10}"
            f"{_gb(u.free):<10}{u.percent:.0f}%"
        )
    return _ok('\n'.join(rows) + '\n')


def _network_diagnostic(payload):
    """Ping a host (default 8.8.8.8) and return latency stats. No sudo required."""
    host = payload.get('host', '8.8.8.8')
    if not (isinstance(host, str) and re.match(r'^[A-Za-z0-9._-]{1,253}$', host)):
        return _err('host must match ^[A-Za-z0-9._-]{1,253}$')
    if _IS_WINDOWS:
        return _run(['ping', '-n', '4', host], timeout=20)
    return _run(['ping', '-c', '4', host], timeout=20)


def _flush_dns(payload):
    """Flush the DNS resolver cache. macOS/Linux require sudo (will fail without it);
    Windows works without admin elevation."""
    if _IS_WINDOWS:
        return _run(['ipconfig', '/flushdns'])
    if _IS_MACOS:
        # Both commands need sudo on modern macOS — will return non-zero without it.
        flush = _run(['dscacheutil', '-flushcache'])
        kill = _run(['killall', '-HUP', 'mDNSResponder'])
        return _ok(
            (flush.get('stdout') or '') + (kill.get('stdout') or ''),
            (flush.get('stderr') or '') + (kill.get('stderr') or ''),
            flush['exitCode'] or kill['exitCode'],
        )
    # Linux (systemd-resolved)
    return _run(['systemd-resolve', '--flush-caches'])


def _restart_wifi(payload):
    """Toggle Wi-Fi off then on. macOS works WITHOUT sudo via networksetup."""
    if _IS_WINDOWS:
        # Win 10/11: netsh wlan needs admin. Best-effort.
        off = _run(['netsh', 'wlan', 'disconnect'])
        time.sleep(1)
        on = _run(['netsh', 'wlan', 'connect', 'name=auto'])
        return _ok((off.get('stdout') or '') + (on.get('stdout') or ''),
                   (off.get('stderr') or '') + (on.get('stderr') or ''),
                   on['exitCode'])
    if _IS_MACOS:
        iface = payload.get('interface', 'en0')
        if not re.match(r'^en[0-9]{1,2}$', iface):
            return _err('interface must match ^en[0-9]{1,2}$')
        off = _run(['networksetup', '-setairportpower', iface, 'off'])
        if off['exitCode'] != 0:
            return off
        time.sleep(1)
        on = _run(['networksetup', '-setairportpower', iface, 'on'])
        return _ok((off.get('stdout') or '') + (on.get('stdout') or ''),
                   (off.get('stderr') or '') + (on.get('stderr') or ''),
                   on['exitCode'])
    # Linux (NetworkManager)
    off = _run(['nmcli', 'radio', 'wifi', 'off'])
    time.sleep(1)
    on = _run(['nmcli', 'radio', 'wifi', 'on'])
    return _ok((off.get('stdout') or '') + (on.get('stdout') or ''),
               (off.get('stderr') or '') + (on.get('stderr') or ''),
               on['exitCode'])


class _DerivedApp:
    """Minimal app metadata for an unregistered display name.

    Used when restart_app is called for an app NOT in app_registry. Derives
    process name and (Mac) launch hint from the display name. cache_paths
    and package_manager are intentionally empty so clear_app_cache and
    update_app cannot accidentally consume a derived entry — those actions
    are registry-only.
    """

    def __init__(self, display_name: str):
        base = display_name[:-4] if display_name.lower().endswith(".exe") else display_name
        self.key = display_name
        self.display_name = base
        self.process_name = {"darwin": base, "win32": f"{base}.exe"}
        # Mac: `open -a <display_name>` works without an absolute path.
        # Win: no reliable launch path without registry data — handler
        # skips relaunch in that case and tells the user to relaunch manually.
        self.launch_path = {"darwin": base, "win32": ""}
        self.cache_paths = {"darwin": [], "win32": []}
        self.package_manager = {"darwin": None, "win32": None}


def _restart_app(payload):
    """Quit (and optionally relaunch) an app by name.

    First tries the curated registry (chrome / firefox / teams / etc.).
    For unregistered names (WhatsApp, Notion, Spotify, anything else) it
    derives minimal metadata from the display name and does best-effort
    AppleScript-quit / taskkill — same surface as the registry path but
    without app-specific tuning.

    payload.relaunch (default True): if False, the handler quits the app
    but does NOT reopen it. Use when the user says "close X" rather than
    "restart X".
    """
    import platform as _p
    sysname = _p.system()
    app_name = payload.get("app")
    if not isinstance(app_name, str) or not app_name:
        return _err("app must be a non-empty string")
    if not _APP_NAME.match(app_name):
        return _err("app must match ^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$")
    relaunch = payload.get("relaunch", True)
    try:
        app = get_app(app_name)
        derived = False
    except KeyError:
        app = _DerivedApp(app_name)
        derived = True

    os_key = "darwin" if sysname == "Darwin" else "win32" if sysname == "Windows" else None
    if os_key is None:
        return _err(f"unsupported_os: {sysname}")

    proc_name = app.process_name.get(os_key, "")
    if not proc_name:
        return _err(f"unknown_app: no process_name for {app_name} on {sysname}")

    notes = []
    if derived:
        notes.append(f"using best-effort fallback for unregistered app '{app_name}'")

    if sysname == "Darwin":
        _run(["osascript", "-e", f'tell application "{app.display_name}" to quit'])
        notes.append("requested AppleScript quit")
        # Shorter grace period — most apps quit in <1s. 2s is enough head-room.
        _time.sleep(2)
        if _process_is_running(proc_name):
            # Use `killall <name>` (matches BINARY name) rather than `pkill -f <name>`
            # (matches FULL argv). pkill -f over-matches: pkill -f Claude would hit
            # any process with "Claude" in argv. killall is safer and is the canonical
            # macOS force-quit verb.
            _run(["killall", proc_name])
            notes.append("force-killed after grace period")
            _time.sleep(1)
            if _process_is_running(proc_name):
                # Continue to the relaunch anyway — the app may have already
                # restarted (e.g., Claude.app auto-respawns via launchd). The
                # important thing is that the user sees their app running.
                notes.append(f"warning: {app_name} respawned during kill — proceeding to relaunch")
        if not relaunch:
            notes.append("closed (relaunch=false — left shut down per user request)")
            return _ok(stdout="; ".join(notes))
        # On Mac, `open -a <display_name>` resolves via LaunchServices whether
        # the entry is curated or derived — no absolute path needed.
        r = _run(["open", "-a", app.display_name])
        if r["exitCode"] != 0:
            return _err(f"failed_to_relaunch: {r['stderr']}")
        notes.append("relaunched")
        return _ok(stdout="; ".join(notes))

    if sysname == "Windows":
        _run(["taskkill", "/IM", proc_name])
        notes.append("requested graceful taskkill")
        _time.sleep(5)
        if _process_is_running(proc_name):
            _run(["taskkill", "/F", "/IM", proc_name])
            notes.append("force-killed after grace period")
            _time.sleep(1)
            if _process_is_running(proc_name):
                return _err(f"failed_to_terminate: {app_name}")
        if not relaunch:
            notes.append("closed (relaunch=false — left shut down per user request)")
            return _ok(stdout="; ".join(notes))
        launch = app.launch_path.get("win32", "")
        if launch:
            r = _run(["powershell", "-NoProfile", "-Command", f"Start-Process '{launch}'"])
            if r["exitCode"] != 0:
                return _err(f"failed_to_relaunch: {r['stderr']}")
            notes.append("relaunched")
        else:
            # Unregistered app on Windows — no launch path. User relaunches manually.
            notes.append("terminated; relaunch manually (no launch path for unregistered app)")
        return _ok(stdout="; ".join(notes))

    return _err(f"unsupported_os: {sysname}")


def _clear_app_cache(payload):
    """Wipe a known app's cache dirs. Refuses if the app is running."""
    import os as _os
    import shutil as _shutil
    import platform as _p
    sysname = _p.system()
    app_key = payload.get("app")
    try:
        app = get_app(app_key)
    except KeyError:
        return _err(f"unknown_app: {app_key}")

    os_key = "darwin" if sysname == "Darwin" else "win32" if sysname == "Windows" else None
    if os_key is None:
        return _err(f"unsupported_os: {sysname}")

    proc_name = app.process_name.get(os_key, "")
    if proc_name and _process_is_running(proc_name):
        return _err(f"app_running: chain restart_app first to safely clear {app_key} cache")

    paths = app.cache_paths.get(os_key, [])
    cleared, errors = [], []
    for p in paths:
        expanded = _os.path.expandvars(_os.path.expanduser(p))
        try:
            if _os.path.isdir(expanded):
                _shutil.rmtree(expanded)
                cleared.append(expanded)
            elif _os.path.isfile(expanded):
                _os.unlink(expanded)
                cleared.append(expanded)
            # else: missing path — idempotent skip
        except OSError as e:
            errors.append(f"{expanded}: {e}")

    if errors and not cleared:
        return _err("clear_failed: " + "; ".join(errors))
    out = f"cleared {len(cleared)} cache path(s) for {app_key}"
    if errors:
        out += f"; with {len(errors)} skipped: " + "; ".join(errors[:3])
    return _ok(stdout=out)


def _update_app(payload):
    """Update a single app by package id.

    Windows -> winget by id. macOS -> brew cask if brew manages it, else `mas`
    for a numeric App Store id, else report no_updater. Registry keys
    (chrome/firefox/...) still resolve to their curated package id for
    backward compatibility. Runs with a long timeout (updates are slow).
    """
    import platform as _p
    sysname = _p.system()
    app = payload.get("app")
    if not isinstance(app, str) or not _PKG_ID.match(app):
        return _err("invalid_app: must match package-id pattern")

    os_key = "darwin" if sysname == "Darwin" else "win32" if sysname == "Windows" else None
    if os_key is None:
        return _err(f"unsupported_os: {sysname}")

    try:
        pm = get_app(app).package_manager.get(os_key)
    except KeyError:
        pm = None

    if sysname == "Windows":
        # Registry id, or a dotted token looks like a winget id (Zoom.Zoom);
        # otherwise treat the string as a display name (--name).
        if pm:
            selector = ["--id", pm[1]]
        elif "." in app and " " not in app:
            selector = ["--id", app]
        else:
            selector = ["--name", app]
        check = _run(["winget", "upgrade", *selector, "--query-only",
                      "--accept-source-agreements", "--include-unknown"])
        low = check["stdout"].lower()
        if ("no applicable upgrade" in low) or ("no installed package" in low) or (not check["stdout"].strip()):
            return _ok(stdout=f"{app} already_current")
        upg = _run(["winget", "upgrade", *selector, "--silent",
                    "--accept-source-agreements", "--accept-package-agreements", "--include-unknown"],
                   timeout=_UPDATE_TIMEOUT)
        if upg["exitCode"] != 0:
            return _err(f"upgrade_failed: {(upg['stderr'] or upg['stdout'])[:500]}")
        return _ok(stdout=f"{app} upgraded\n{upg['stdout'][:1000]}")

    # macOS
    cask = pm[2] if pm else _slugify(app)
    check = _run(["brew", "outdated", "--cask", cask])
    if check["exitCode"] == 0:
        if not check["stdout"].strip():
            return _ok(stdout=f"{app} already_current")
        upg = _run(["brew", "upgrade", "--cask", cask], timeout=_UPDATE_TIMEOUT)
        if upg["exitCode"] != 0:
            return _err(f"upgrade_failed: {(upg['stderr'] or upg['stdout'])[:500]}")
        return _ok(stdout=f"{app} upgraded\n{upg['stdout'][:1000]}")
    if app.isdigit():
        upg = _run(["mas", "upgrade", app], timeout=_UPDATE_TIMEOUT)
        if upg["exitCode"] != 0:
            return _err(f"upgrade_failed: {(upg['stderr'] or upg['stdout'])[:500]}")
        return _ok(stdout=f"{app} upgraded (App Store)\n{upg['stdout'][:500]}")
    return _err(f"no_updater: {app} isn't managed by brew or the App Store on this device")


def _update_all(payload):
    """Update every outdated THIRD-PARTY app. Excludes OS/Apple updates by design.

    Windows -> winget upgrade --all. macOS -> brew upgrade (casks+formulae) then
    `mas upgrade` if mas is installed. Long timeout; returns combined output.
    """
    import platform as _p
    sysname = _p.system()

    if sysname == "Windows":
        r = _run(["winget", "upgrade", "--all", "--silent",
                  "--accept-source-agreements", "--accept-package-agreements", "--include-unknown"],
                 timeout=_UPDATE_TIMEOUT)
        return _ok(stdout=f"winget upgrade --all (exit {r['exitCode']})\n{r['stdout'][:2000]}",
                   stderr=(r['stderr'] or '')[:500], exit_code=0)

    if sysname == "Darwin":
        brew = _run(["brew", "upgrade"], timeout=_UPDATE_TIMEOUT)
        out = f"brew upgrade (exit {brew['exitCode']})\n{brew['stdout'][:1500]}"
        mas = _run(["mas", "upgrade"], timeout=_UPDATE_TIMEOUT)
        if "command not found" not in (mas.get("stderr") or ""):
            out += f"\n\nmas upgrade (exit {mas['exitCode']})\n{mas['stdout'][:500]}"
        return _ok(stdout=out)

    return _err(f"unsupported_os: {sysname}")


def _empty_trash(payload):
    """Empty user Trash (macOS) / Recycle Bin (Windows)."""
    import platform as _p
    sysname = _p.system()
    if sysname == "Darwin":
        before = _run(["df", "-k", "/"])
        r = _run(["osascript", "-e", 'tell application "Finder" to empty trash'])
        after = _run(["df", "-k", "/"])
        if r["exitCode"] != 0:
            return _err(f"empty_failed: {r['stderr'][:300]}")
        before_lines = before["stdout"].splitlines()
        after_lines = after["stdout"].splitlines()
        before_line = before_lines[-1] if before_lines else "(df unavailable)"
        after_line = after_lines[-1] if after_lines else "(df unavailable)"
        return _ok(stdout=f"trash emptied\nbefore: {before_line}\nafter:  {after_line}")
    if sysname == "Windows":
        r = _run(["powershell", "-NoProfile", "-Command", "Clear-RecycleBin -Force"])
        if r["exitCode"] != 0:
            return _err(f"empty_failed: {r['stderr'][:300]}")
        msg = "recycle bin cleared"
        if r["stderr"].strip():
            msg += f"\nnotes: {r['stderr'][:300]}"
        return _ok(stdout=msg)
    return _err(f"unsupported_os: {sysname}")


def _clear_system_caches(payload):
    """Wipe user-space caches older than 7 days. Designed to be regenerable;
    7-day age filter avoids disrupting running apps.
    """
    import os as _os
    import platform as _p
    sysname = _p.system()
    if sysname == "Darwin":
        home_caches = _os.path.expanduser("~/Library/Caches")
        r = _run([
            "find", home_caches, "-mindepth", "1", "-maxdepth", "2",
            "-atime", "+7", "-exec", "rm", "-rf", "{}", "+",
        ])
        return _ok(stdout=f"cleared {home_caches} (>7 days untouched)\n{r['stdout'][:1000]}")
    if sysname == "Windows":
        _run(["cmd", "/c", "del", "/Q", "/S", "%TEMP%\\*"])
        _run(["cmd", "/c", "del", "/Q", "/S", "%LOCALAPPDATA%\\Temp\\*"])
        return _ok(stdout="cleared %TEMP% and %LOCALAPPDATA%\\Temp (in-use files skipped)")
    return _err(f"unsupported_os: {sysname}")


def _reset_printing_system(payload):
    """Restart the print spooler and clear queued jobs."""
    import platform as _p
    sysname = _p.system()
    if sysname == "Darwin":
        # Clear the user-visible queue first via the canonical CUPS API
        # (no sudo needed — cancel honors lp group / job-owner permissions).
        _run(["/usr/bin/cancel", "-a"])
        # Then HUP cupsd to refresh the daemon (this is the privileged step).
        r1 = _run(["sudo", "-n", "/usr/bin/killall", "-HUP", "cupsd"])
        if r1["exitCode"] != 0:
            return _err(f"needs_sudoers: cupsd HUP failed: {r1['stderr'][:300]}")
        post = _run(["lpstat", "-r"])
        return _ok(stdout=f"queue cleared; cups restarted\n{post['stdout']}")
    if sysname == "Windows":
        _run(["net", "stop", "spooler"])
        _run(["cmd", "/c", "del", "/Q", "%WINDIR%\\System32\\spool\\PRINTERS\\*"])
        r3 = _run(["net", "start", "spooler"])
        if r3["exitCode"] != 0:
            return _err(f"service_unresponsive: spooler restart failed: {r3['stderr'][:300]}")
        return _ok(stdout="print spooler restarted; queue cleared")
    return _err(f"unsupported_os: {sysname}")


def _restart_audio(payload):
    """Restart the system audio service. coreaudiod auto-respawns on Mac."""
    import platform as _p
    sysname = _p.system()
    if sysname == "Darwin":
        r = _run(["sudo", "-n", "/usr/bin/killall", "coreaudiod"])
        if r["exitCode"] != 0:
            return _err(f"needs_sudoers: coreaudiod kill failed: {r['stderr'][:300]}")
        return _ok(stdout="coreaudiod killed; will auto-respawn")
    if sysname == "Windows":
        _run(["net", "stop", "audiosrv"])
        r = _run(["net", "start", "audiosrv"])
        if r["exitCode"] != 0:
            return _err(f"service_unresponsive: audiosrv restart failed: {r['stderr'][:300]}")
        return _ok(stdout="audio service restarted")
    return _err(f"unsupported_os: {sysname}")


def _list_installed_apps(payload):
    from inventory import scan_installed_apps
    try:
        apps = scan_installed_apps()
        return {
            'status': 'success',
            'stdout': json.dumps(apps),
            'stderr': '',
            'exitCode': 0,
        }
    except Exception as e:
        return {
            'status': 'error',
            'stdout': '',
            'stderr': str(e),
            'exitCode': 1,
        }


def _diagnose(payload):
    """Gather structured diagnostic evidence for a focus. Returns the bundle as
    JSON in stdout for the AI to reason over. Read-only; delegates to diagnose.py."""
    focus = payload.get('focus')
    valid = ('performance', 'general', 'app_crash', 'network')
    if focus not in valid:
        return _err(f"invalid focus: must be one of {', '.join(valid)}")
    app = payload.get('app')
    if focus == 'app_crash' and (not isinstance(app, str) or not app):
        return _err("app required for app_crash focus")
    import diagnose  # lazy import — keeps agent startup light; no circular dependency
    bundle = diagnose.run(focus, app if isinstance(app, str) else None)
    return _ok(stdout=json.dumps(bundle))


def _handle_ransomware_rescan(payload: dict):
    """Read-only canary integrity check for SP-C VERIFY step."""
    import ransomware_monitor
    status = ransomware_monitor.canary_status()
    return _ok(json.dumps(status), '', 0)


def _handle_ransomware_rebaseline(payload: dict):
    """Operator-invoked recovery from a canary encrypted IN PLACE (F10).

    Deliberately NOT part of the SP-C chain: the VERIFY step runs right after
    a restore, so re-baselining automatically would make that verify trivially
    pass and let isolation be lifted on a host whose data was never recovered.
    Run only once a human has confirmed the host is genuinely clean.
    """
    import ransomware_monitor
    res = ransomware_monitor.rebaseline_canaries()
    return _ok(json.dumps(res), '', 0)


_HANDLERS = {
    'kill_process': _kill_process,
    'restart_service': _restart_service,
    'reboot': _reboot,
    'list_processes': _list_processes,
    'disk_usage': _disk_usage,
    'network_diagnostic': _network_diagnostic,
    'flush_dns': _flush_dns,
    'restart_wifi': _restart_wifi,
    'restart_app': _restart_app,
    'clear_app_cache': _clear_app_cache,
    'update_app': _update_app,
    'update_all': _update_all,
    'empty_trash': _empty_trash,
    'clear_system_caches': _clear_system_caches,
    'reset_printing_system': _reset_printing_system,
    'restart_audio': _restart_audio,
    'list_installed_apps': _list_installed_apps,
    'diagnose': _diagnose,
    'ransomware_rescan': _handle_ransomware_rescan,
    'ransomware_rebaseline': _handle_ransomware_rebaseline,
}

# Server-grade actions (PSR autonomous-remediation, wave 1) live in their own
# module to keep this file focused. Imported here (after _HANDLERS exists) so the
# lazy `from action_handler import _run/_ok/_err` inside them resolves cleanly.
# Route through server_actions.handle() so pre_state + reverse_action are attached
# on the live dispatch path (not just when calling handle() directly).
from server_actions import handle as _sa_handle

_HANDLERS.update({
    'server_diagnostics': partial(_sa_handle, 'server_diagnostics'),
    'disk_cleanup': partial(_sa_handle, 'disk_cleanup'),
    'restart_service_tree': partial(_sa_handle, 'restart_service_tree'),
    'recycle_app_pool': partial(_sa_handle, 'recycle_app_pool'),
    'iisreset': partial(_sa_handle, 'iisreset'),
})

from backup_agent import (
    backup_run as _backup_run, backup_check as _backup_check,
    backup_snapshots as _backup_snapshots,
    backup_test_restore as _backup_test_restore,
    backup_restore as _backup_restore,
    backup_restore_in_place as _backup_restore_in_place,
)
_HANDLERS.update({
    'backup_run': _backup_run,
    'backup_check': _backup_check,
    'backup_snapshots': _backup_snapshots,
    'backup_test_restore': _backup_test_restore,
    'backup_restore': _backup_restore,
    'backup_restore_in_place': _backup_restore_in_place,
})

# Ransomware containment actions (SP-B).
from containment import (
    isolate_host as _isolate_host,
    release_host as _release_host,
    kill_encryptor as _kill_encryptor,
)
_HANDLERS.update({
    'isolate_host': _isolate_host,
    'release_host': _release_host,
    'kill_encryptor': _kill_encryptor,
})

# Decommission (customer offboarding). Dispatched only by the server's
# decommission flow; the handler acks first, then a detached helper stops us.
from decommission_agent import agent_decommission as _agent_decommission
_HANDLERS.update({
    'agent_decommission': _agent_decommission,
})


def execute(action):
    action_type = action.get('type')
    payload = action.get('payload') or {}
    handler = _HANDLERS.get(action_type)
    if handler is None:
        return {'status': 'error', 'stdout': '', 'stderr': f'unsupported action: {action_type}', 'exitCode': 1}
    return handler(payload)
