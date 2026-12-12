"""Windows-Server-grade remote actions (PSR autonomous-remediation, wave 1).

One read-only diagnostic report plus four mutating fixes. Windows-first; the
psutil-based reports (disk, topproc) work cross-platform, every mutator returns
a clean "unsupported on <platform>" error off Windows.

Shared primitives (_run/_ok/_err) are imported lazily from action_handler inside
each function to avoid an import cycle: action_handler imports THIS module at the
end of its module body to register the handlers, so a top-level
`from action_handler import ...` here would be circular. By the time these
functions execute, action_handler is fully loaded.
"""
import platform
import re

import pre_state as _pre_state

_IS_WINDOWS = platform.system().lower().startswith('win')
_SERVICE_NAME = re.compile(r'^[A-Za-z0-9._-]{1,64}$')
# IIS app-pool display name — mirrors the server's APP_POOL validator. Re-validated
# here (defense in depth) before interpolation into an argv element.
_APP_POOL = re.compile(r'^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$')
_REPORTS = ('status', 'eventlog', 'topproc', 'disk', 'updates', 'all')


def _unsupported(action):
    from action_handler import _err
    return _err(f"{action} is only supported on Windows Server")


# --- server_diagnostics (read-only) ----------------------------------------

def _diag_status(payload):
    from action_handler import _run
    svc = payload.get('service')
    if not svc:
        return "(no service specified)"
    if not _SERVICE_NAME.match(str(svc)):
        return "(invalid service name)"
    if _IS_WINDOWS:
        q = _run(['sc.exe', 'query', svc])
        d = _run(['sc.exe', 'enumdepend', svc])
        return ((q.get('stdout') or q.get('stderr') or '')
                + '\n-- dependents --\n'
                + (d.get('stdout') or d.get('stderr') or ''))
    r = _run(['systemctl', 'status', svc, '--no-pager'])
    return r.get('stdout') or r.get('stderr') or ''


def _diag_eventlog(payload):
    from action_handler import _run
    if _IS_WINDOWS:
        ps = ("Get-WinEvent -FilterHashtable @{LogName=@('System','Application');Level=@(1,2)} "
              "-MaxEvents 25 | Format-List TimeCreated,Id,LevelDisplayName,ProviderName,Message")
        r = _run(['powershell', '-NoProfile', '-NonInteractive', '-Command', ps], timeout=30)
        return r.get('stdout') or r.get('stderr') or "(no recent errors)"
    r = _run(['journalctl', '-p', 'err', '-n', '50', '--no-pager'], timeout=20)
    return r.get('stdout') or r.get('stderr') or "(no recent errors)"


def _diag_topproc(payload):
    import psutil
    procs = []
    for p in psutil.process_iter(['pid', 'name', 'memory_info']):
        try:
            mi = p.info.get('memory_info')
            rss = mi.rss if mi else 0
            procs.append((rss, p.info.get('pid'), p.info.get('name') or '?'))
        except Exception:
            continue
    rows = [f"{'PID':<8}{'RSS(MB)':<10}NAME"]
    for rss, pid, name in sorted(procs, reverse=True)[:10]:
        rows.append(f"{pid:<8}{rss / (1024 ** 2):<10.0f}{name}")
    return '\n'.join(rows)


def _diag_disk(payload):
    import psutil
    def _gb(n):
        return f"{n / (1024 ** 3):.1f}G"
    rows = [f"{'Mount':<10}{'Size':<10}{'Used':<10}{'Free':<10}Use%"]
    for part in psutil.disk_partitions(all=False):
        try:
            u = psutil.disk_usage(part.mountpoint)
        except (PermissionError, OSError):
            continue
        flag = '  <-- LOW' if u.percent >= 90 else ''
        rows.append(f"{part.mountpoint:<10}{_gb(u.total):<10}{_gb(u.used):<10}"
                    f"{_gb(u.free):<10}{u.percent:.0f}%{flag}")
    return '\n'.join(rows)


def _diag_updates(payload):
    from action_handler import _run
    if _IS_WINDOWS:
        ps = ("$s=(New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher();"
              "$r=$s.Search('IsInstalled=0 and IsHidden=0');"
              "Write-Output ('Pending updates: ' + $r.Updates.Count);"
              "$r.Updates | ForEach-Object { Write-Output $_.Title }")
        r = _run(['powershell', '-NoProfile', '-NonInteractive', '-Command', ps], timeout=45)
        return r.get('stdout') or r.get('stderr') or "(unable to query updates)"
    r = _run(['apt', 'list', '--upgradable'], timeout=30)
    return r.get('stdout') or "(update scan unsupported on this platform)"


_DIAG_SECTIONS = {
    'status': _diag_status,
    'eventlog': _diag_eventlog,
    'topproc': _diag_topproc,
    'disk': _diag_disk,
    'updates': _diag_updates,
}


def server_diagnostics(payload):
    from action_handler import _ok, _err
    report = payload.get('report', 'all')
    if report not in _REPORTS:
        return _err(f"report must be one of {', '.join(_REPORTS)}")
    wanted = (['status', 'eventlog', 'topproc', 'disk', 'updates']
              if report == 'all' else [report])
    sections = []
    for r in wanted:
        try:
            body = _DIAG_SECTIONS[r](payload)
        except Exception as e:  # one section must never crash the whole report
            body = f"(error: {e})"
        sections.append(f"=== {r} ===\n{body}")
    return _ok('\n\n'.join(sections) + '\n')


# --- disk_cleanup (mutating) ------------------------------------------------

_CLEANUP_TARGETS = ('temp', 'windows_update_cache', 'recycle_bin')


def _system_drive_free_gb():
    import os
    import psutil
    drive = os.environ.get('SystemDrive', 'C:') + '\\'
    try:
        return psutil.disk_usage(drive).free / (1024 ** 3)
    except (OSError, PermissionError):
        return None


def _clean_temp():
    import os
    import glob
    import shutil
    import time
    cutoff = time.time() - 24 * 3600  # only entries older than 1 day
    removed = 0
    dirs = {os.environ.get('TEMP', r'C:\Windows\Temp'), r'C:\Windows\Temp'}
    for d in dirs:
        for entry in glob.glob(os.path.join(d, '*')):
            try:
                if os.path.getmtime(entry) > cutoff:
                    continue
                if os.path.isdir(entry):
                    shutil.rmtree(entry, ignore_errors=True)
                else:
                    os.remove(entry)
                if not os.path.exists(entry):
                    removed += 1
            except OSError:
                continue
    return f"temp: removed {removed} entries"


def _wait_for_service_stopped(name, attempts=5, delay=1.0):
    """Best-effort poll of sc.exe query until the service reports STOPPED."""
    import time
    from action_handler import _run
    for _ in range(attempts):
        r = _run(['sc.exe', 'query', name])
        if 'STOPPED' in (r.get('stdout') or '').upper():
            return True
        time.sleep(delay)
    return False


def _clean_wu_cache():
    import os
    import glob
    import shutil
    from action_handler import _run
    _run(['sc.exe', 'stop', 'wuauserv'], timeout=30)
    _wait_for_service_stopped('wuauserv')
    removed = 0
    dl = os.path.join(os.environ.get('SystemRoot', r'C:\Windows'),
                      'SoftwareDistribution', 'Download')
    for entry in glob.glob(os.path.join(dl, '*')):
        try:
            if os.path.isdir(entry):
                shutil.rmtree(entry, ignore_errors=True)
            else:
                os.remove(entry)
            if not os.path.exists(entry):   # count only if it's actually gone
                removed += 1
        except OSError:
            continue
    _run(['sc.exe', 'start', 'wuauserv'], timeout=30)
    return f"windows_update_cache: removed {removed} entries"


def _clean_recycle_bin():
    from action_handler import _run
    ps = "Clear-RecycleBin -Force -ErrorAction SilentlyContinue"
    r = _run(['powershell', '-NoProfile', '-NonInteractive', '-Command', ps], timeout=45)
    return ("recycle_bin: cleared" if r.get('exitCode') == 0
            else f"recycle_bin: {(r.get('stderr') or '').strip() or 'attempted'}")


def disk_cleanup(payload):
    from action_handler import _ok, _err
    if not _IS_WINDOWS:
        return _unsupported('disk_cleanup')
    targets = payload.get('targets')
    if targets is None:
        targets = list(_CLEANUP_TARGETS)
    if not isinstance(targets, list) or any(t not in _CLEANUP_TARGETS for t in targets):
        return _err(f"targets must be a subset of {list(_CLEANUP_TARGETS)}")
    if not targets:
        return _err("targets must not be empty")
    before = _system_drive_free_gb()
    log = []
    if 'temp' in targets:
        log.append(_clean_temp())
    if 'windows_update_cache' in targets:
        log.append(_clean_wu_cache())
    if 'recycle_bin' in targets:
        log.append(_clean_recycle_bin())
    after = _system_drive_free_gb()
    summary = ''
    if before is not None and after is not None:
        summary = (f"Free on system drive: {before:.1f}G -> {after:.1f}G "
                   f"(freed {after - before:.1f}G)\n")
    return _ok(summary + '\n'.join(log))


# --- restart_service_tree (mutating) ----------------------------------------

def _extract_pid(sc_queryex_stdout):
    m = re.search(r'PID\s*:\s*(\d+)', sc_queryex_stdout or '')
    pid = int(m.group(1)) if m else 0
    return pid if pid > 0 else None


def restart_service_tree(payload):
    from action_handler import _ok, _err, _run
    name = payload.get('name')
    if not (isinstance(name, str) and _SERVICE_NAME.match(name)):
        return _err('service name must match ^[A-Za-z0-9._-]{1,64}$')
    if not _IS_WINDOWS:
        return _unsupported('restart_service_tree')
    # _SERVICE_NAME has no quotes/$/spaces, so single-quoting for PowerShell is safe.
    ps = f"Restart-Service -Name '{name}' -Force -ErrorAction Stop"
    r = _run(['powershell', '-NoProfile', '-NonInteractive', '-Command', ps], timeout=50)
    if r.get('exitCode') == 0:
        return _ok(f"restarted {name} (with dependents)\n" + (r.get('stdout') or ''))
    if payload.get('kill_if_hung'):
        q = _run(['sc.exe', 'queryex', name])
        pid = _extract_pid(q.get('stdout', ''))
        if pid:
            _run(['taskkill', '/F', '/PID', str(pid)])
            start = _run(['sc.exe', 'start', name])
            started_ok = (start.get('exitCode') or 0) == 0
            note = ("force-killed and started" if started_ok
                    else "force-killed but start failed")
            return _ok(
                f"{note}: {name} (pid {pid})\n" + (start.get('stdout') or ''),
                start.get('stderr') or '',
                start.get('exitCode') or 0,
            )
    return _err(f"failed to restart {name}: {(r.get('stderr') or '').strip()}")


# --- recycle_app_pool (mutating) --------------------------------------------

def recycle_app_pool(payload):
    import os
    from action_handler import _ok, _err, _run
    pool = payload.get('pool')
    if not (isinstance(pool, str) and _APP_POOL.match(pool)):
        return _err('pool must match ^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$')
    if not _IS_WINDOWS:
        return _unsupported('recycle_app_pool')
    appcmd = os.path.join(os.environ.get('SystemRoot', r'C:\Windows'),
                          'system32', 'inetsrv', 'appcmd.exe')
    # pool is one argv element (shell=False) so spaces are safe and need no quoting.
    r = _run([appcmd, 'recycle', 'apppool', f'/apppool.name:{pool}'], timeout=30)
    return _ok(r.get('stdout') or '', r.get('stderr') or '', r.get('exitCode') or 0)


# --- iisreset (mutating) ----------------------------------------------------

def iisreset(payload):
    from action_handler import _ok, _run
    if not _IS_WINDOWS:
        return _unsupported('iisreset')
    r = _run(['iisreset', '/restart'], timeout=50)
    return _ok(r.get('stdout') or '', r.get('stderr') or '', r.get('exitCode') or 0)


# --- unified dispatch with pre-state wiring ---------------------------------

# Read-only action: excluded from pre-state capture.
_READ_ONLY = {'server_diagnostics'}

# All handlers exposed by this module (mutating + read-only).
_ALL_HANDLERS = {
    'server_diagnostics': server_diagnostics,
    'disk_cleanup': disk_cleanup,
    'restart_service_tree': restart_service_tree,
    'recycle_app_pool': recycle_app_pool,
    'iisreset': iisreset,
}


def handle(action_type: str, payload: dict) -> dict:
    """Dispatch to the named handler, attaching pre-state to mutating actions.

    Mutating action results gain two extra keys:
      - ``pre_state``      – snapshot captured BEFORE execution (never raises)
      - ``reverse_action`` – dispatchable descriptor or None for irreversible
    Read-only actions (server_diagnostics) are passed through unchanged.
    Unknown action types return an error dict.
    """
    handler = _ALL_HANDLERS.get(action_type)
    if handler is None:
        return {'status': 'error', 'stdout': '', 'stderr': f'unsupported action: {action_type}', 'exitCode': 1}

    if action_type in _READ_ONLY:
        return handler(payload)

    # Mutating path: capture pre-state BEFORE execution.
    snap = _pre_state.capture_pre_state(action_type, payload)
    result = handler(payload)
    result['pre_state'] = snap
    result['reverse_action'] = _pre_state.reverse_action(action_type, payload, snap)
    return result
