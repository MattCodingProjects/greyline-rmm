"""
Server-health monitor — service watchlist, event-log errors, and
reboot/update state for devices marked as servers.

Activation is config-driven: the monitor server pushes a serverProfile
({isServer, watchedServices, eventLogScan, rebootCheck}) via the existing
config_update socket event. Non-server devices never scan.

State-machine semantics mirror security_monitor: a signal fires on the
OK->bad transition, re-fires every REFIRE_SECONDS while still bad (safety
net for webhook deliveries dropped downstream — PSR dedup makes re-fires
idempotent), and emits a status:"resolved" signal when the condition
clears. The resolved signal MUST reuse the IDENTICAL title: PSR closes
alerts by hash(source|title|service).

Probes are injected (scan(probes=...)) so all platform paths are
unit-testable; the platform implementations live in this module too
(PROBES) but are only exercised on their own OS.
"""
import logging
import os
import re
import subprocess
import sys
import time

import config

# Service-name allowlist — validated once in update_profile before names ever
# reach launchctl/systemctl argv.  First character must be alphanumeric (rules
# out leading dashes that would be parsed as CLI options); interior characters
# allow dots, underscores, and dashes; capped at 64 chars.  This charset is
# deliberately a strict SUBSET of action_handler._SAFE_NAME (which restart_service
# validates against) — every watched service must be restartable, so we must not
# permit any character (e.g. a space) that restart_service would later reject and
# silently no-op on.  The agent must not trust upstream validation alone — this
# mirrors the _restart_app precedent in action_handler._APP_NAME (defense in depth).
_SERVICE_NAME_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')

logger = logging.getLogger(__name__)

# Re-fire a still-bad condition this often (seconds).
REFIRE_SECONDS = 1800
# Reboot/update probes are slow/low-urgency — check hourly, not every scan.
REBOOT_CHECK_SECONDS = 3600
# System drive at/above this % used → disk-low signal (→ disk_cleanup runbook).
DISK_LOW_PCT = 90

# IIS-wedged liveness probe: W3SVC running but neither of these ports accepts.
IIS_PROBE_PORTS = (80, 443)
IIS_PROBE_TIMEOUT = 2  # seconds per port

_profile = {
    'isServer': False,
    'watchedServices': [],
    'eventLogScan': True,
    'rebootCheck': True,
}

# key -> timestamp of the last firing emit (presence == condition active)
_firing = {}
_last_reboot_check = None


# ---------------------------------------------------------------------------
# Title helpers — title identity is the correctness invariant for PSR alert
# resolution (PSR closes alerts by hash(source|title|service)), so firing and
# resolved paths MUST produce the identical string.
# ---------------------------------------------------------------------------

def _title_service_down(name, device):
    return f"Service '{name}' down on {device}"

def _title_eventlog(device):
    return f"Event-log errors on {device}"

def _title_reboot(device):
    return f"Reboot pending on {device}"

def _title_updates(device):
    return f"Updates stale on {device}"

def _title_disk_low(device):
    return f"Low disk space on {device} system drive"

def _title_apppool_stopped(pool, device):
    return f"IIS app pool '{pool}' stopped on {device}"

def _title_iis_wedged(device):
    return f"IIS not responding on {device}"


def reset_state():
    """Test helper — clear all module state."""
    global _last_reboot_check
    _profile.update({'isServer': False, 'watchedServices': [],
                     'eventLogScan': True, 'rebootCheck': True})
    _firing.clear()
    _last_reboot_check = None


def update_profile(profile):
    """Called when the server pushes a serverProfile via config_update.

    Contract: the server always pushes the FULL profile; omitted keys reset
    to defaults.  This function runs on the socket thread — it must NOT touch
    _firing (scan-thread state).
    """
    if not isinstance(profile, dict):
        return
    _profile['isServer'] = bool(profile.get('isServer', False))
    ws = profile.get('watchedServices', [])
    if isinstance(ws, list):
        cleaned = [s.strip() for s in ws if isinstance(s, str) and s.strip()]
        valid, rejected = [], []
        for s in cleaned:
            (valid if _SERVICE_NAME_RE.match(s) else rejected).append(s)
        if rejected:
            logger.warning('update_profile: dropping invalid service names %r '
                           '(must match ^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$)', rejected)
        # Deduplicate preserving order so a misconfigured push can't cause
        # duplicate scans for the same service name.
        _profile['watchedServices'] = list(dict.fromkeys(valid))[:50]
    else:
        _profile['watchedServices'] = []
    _profile['eventLogScan'] = bool(profile.get('eventLogScan', True))
    _profile['rebootCheck'] = bool(profile.get('rebootCheck', True))
    logger.info('Server profile updated: %s', _profile)


def enabled():
    return _profile['isServer']


def _safe_probe(fn, *args):
    """Run a probe; any exception means "unknown" (None) — never a state change."""
    try:
        return fn(*args)
    except Exception as e:
        logger.debug('server-health probe error: %s', e)
        return None


def _transition(key, is_bad, now):
    """Return 'fire', 'resolve', or None for a condition's current state."""
    if is_bad:
        last = _firing.get(key)
        if last is None or (now - last) >= REFIRE_SECONDS:
            _firing[key] = now
            return 'fire'
        return None
    if _firing.pop(key, None) is not None:
        return 'resolve'
    return None


def _signal(severity, kind, title, detail, service=None, status='firing'):
    sig = {
        'severity': severity,
        'type': kind,           # monitor stores this as alert.type
        'detail': detail,
        'category': 'server',
        'kind': kind,
        'title': title,
        'status': status,
    }
    if service is not None:
        sig['service'] = service
    return sig


def scan(now=None, probes=None):
    """Run all enabled checks; return the list of signal dicts to emit."""
    global _last_reboot_check
    if not enabled():
        # NOTE: when isServer flips to False entirely, scan() exits here before
        # pruning can run — we accept that any in-flight firing signals won't
        # get synthetic resolved signals, since a non-server device can't emit.
        return []
    if now is None:
        now = time.time()
    p = probes if probes is not None else PROBES
    signals = []
    device = config.CLIENT_NAME

    # ------------------------------------------------------------------
    # 0. Prune stale _firing entries whose conditions are no longer in the
    #    current profile.  update_profile() runs on the socket thread so it
    #    must not touch _firing; we do it here at the top of every scan.
    # ------------------------------------------------------------------
    current_svcs = set(_profile['watchedServices'])
    for key in list(_firing.keys()):
        if key.startswith('svc:'):
            name = key[4:]
            if name not in current_svcs:
                del _firing[key]
                signals.append(_signal(
                    'CRITICAL', 'service_down',
                    _title_service_down(name, device),
                    f"Watched service '{name}' was removed from the watchlist.",
                    service=name, status='resolved',
                ))
        elif key == 'eventlog' and not _profile['eventLogScan']:
            del _firing[key]
            signals.append(_signal(
                'WARNING', 'eventlog_errors',
                _title_eventlog(device),
                'Event-log scanning was disabled.',
                status='resolved',
            ))
        elif key == 'reboot' and not _profile['rebootCheck']:
            del _firing[key]
            signals.append(_signal(
                'INFO', 'reboot_pending',
                _title_reboot(device),
                'Reboot-check scanning was disabled.',
                status='resolved',
            ))
        elif key == 'updates' and not _profile['rebootCheck']:
            del _firing[key]
            signals.append(_signal(
                'WARNING', 'updates_stale',
                _title_updates(device),
                'Reboot-check scanning was disabled.',
                status='resolved',
            ))

    # 1. Service watchlist
    for svc in _profile['watchedServices']:
        running = _safe_probe(p['service_running'], svc)
        if running is None:
            continue  # unknown — keep prior state
        ev = _transition(f'svc:{svc}', not running, now)
        if ev:
            status = 'firing' if ev == 'fire' else 'resolved'
            detail = (f"Watched service '{svc}' is not running."
                      if status == 'firing'
                      else f"Watched service '{svc}' is running again.")
            signals.append(_signal('CRITICAL', 'service_down',
                                   _title_service_down(svc, device),
                                   detail, service=svc, status=status))

    # 2. Event-log errors (Windows; probe returns [] elsewhere)
    if _profile['eventLogScan']:
        errors = _safe_probe(p['eventlog_errors'])
        if errors is not None:
            ev = _transition('eventlog', bool(errors), now)
            if ev:
                status = 'firing' if ev == 'fire' else 'resolved'
                if status == 'firing':
                    # _eventlog_errors owns the top-5 truncation contract.
                    parts = [f"{e['source']} x{e['count']}" for e in errors]
                    detail = 'Error/Critical events in the last scan window: ' + ', '.join(parts)
                else:
                    detail = 'No new Error/Critical events in the last scan window.'
                signals.append(_signal('WARNING', 'eventlog_errors',
                                       _title_eventlog(device),
                                       detail, status=status))

    # 3. Reboot pending / updates stale — hourly
    if _profile['rebootCheck'] and (_last_reboot_check is None
                                    or (now - _last_reboot_check) >= REBOOT_CHECK_SECONDS):
        # Assign _last_reboot_check after the probes run so a probe failure
        # still advances the window (accepting "miss" rather than spinning).
        pending = _safe_probe(p['reboot_pending'])
        if pending is not None:
            ev = _transition('reboot', bool(pending), now)
            if ev:
                status = 'firing' if ev == 'fire' else 'resolved'
                detail = ('A system reboot is pending (updates installed but not applied).'
                          if status == 'firing' else 'No reboot pending.')
                signals.append(_signal('INFO', 'reboot_pending',
                                       _title_reboot(device), detail, status=status))
        stale = _safe_probe(p['updates_stale'])
        if stale is not None:
            ev = _transition('updates', bool(stale), now)
            if ev:
                status = 'firing' if ev == 'fire' else 'resolved'
                detail = ('OS updates are pending/overdue.' if status == 'firing'
                          else 'OS updates are no longer pending.')
                signals.append(_signal('WARNING', 'updates_stale',
                                       _title_updates(device), detail, status=status))
        _last_reboot_check = now  # unconditional; advances even if probes returned None

    # 4. Disk-low (system drive)
    disk = _safe_probe(p['disk_low'])
    if disk is not None:
        ev = _transition('disk', bool(disk), now)
        if ev:
            status = 'firing' if ev == 'fire' else 'resolved'
            detail = (f"System drive {disk['drive']} is at {disk['percent']}% used."
                      if status == 'firing'
                      else f"System drive disk usage back below {DISK_LOW_PCT}%.")
            signals.append(_signal('WARNING', 'disk_low',
                                   _title_disk_low(device), detail, status=status))

    # 5. IIS application pools stopped (per-pool; probe reports the stopped ones)
    stopped = _safe_probe(p['apppool_stopped'])
    if stopped is not None:
        stopped_set = set(stopped)
        firing_pools = {k[len('pool:'):] for k in _firing if k.startswith('pool:')}
        for pool in (stopped_set | firing_pools):
            ev = _transition(f'pool:{pool}', pool in stopped_set, now)
            if ev:
                status = 'firing' if ev == 'fire' else 'resolved'
                detail = (f"Application pool '{pool}' is in the Stopped state; its site returns HTTP 503."
                          if status == 'firing'
                          else f"Application pool '{pool}' is started again.")
                signals.append(_signal('WARNING', 'apppool_stopped',
                                       _title_apppool_stopped(pool, device),
                                       detail, service=pool, status=status))

    # 6. IIS wedged (W3SVC running but not serving)
    wedged = _safe_probe(p['iis_wedged'])
    if wedged is not None:
        ev = _transition('iis', bool(wedged), now)
        if ev:
            status = 'firing' if ev == 'fire' else 'resolved'
            detail = ("W3SVC is running but IIS accepted no connection on :80 or :443 (wedged)."
                      if status == 'firing'
                      else "IIS is accepting connections again.")
            signals.append(_signal('CRITICAL', 'iis_wedged',
                                   _title_iis_wedged(device), detail, status=status))

    return signals


# ── Platform probes ──────────────────────────────────────────────────────────

class _NoSuchService(Exception):
    """Sentinel: a watched Windows service does not exist (counts as down)."""

try:
    import psutil
    # Use psutil's real exception class if available; guard against test
    # environments where psutil is stubbed with MagicMock (test_action_handler).
    _candidate = getattr(psutil, 'NoSuchProcess', None)
    if isinstance(_candidate, type) and issubclass(_candidate, BaseException):
        _NoSuchService = _candidate  # win_service_get raises a NoSuchProcess subclass
    del _candidate

    def _win_service_get(name):
        return psutil.win_service_get(name)
except ImportError:  # tests on stripped envs
    def _win_service_get(name):
        raise _NoSuchService(name)


def _run_cmd(args, timeout=10):
    """Run a command, return its exit code. Indirection point for tests."""
    kwargs = {'capture_output': True, 'timeout': timeout}
    if sys.platform == 'win32':
        kwargs['creationflags'] = 0x08000000  # CREATE_NO_WINDOW
    return subprocess.run(args, **kwargs).returncode


def _run_output(args, timeout=25):
    """Run a command, return (exit_code, stdout). Indirection point for tests."""
    kwargs = {'capture_output': True, 'text': True, 'timeout': timeout}
    if sys.platform == 'win32':
        kwargs['creationflags'] = 0x08000000  # CREATE_NO_WINDOW
    r = subprocess.run(args, **kwargs)
    return r.returncode, r.stdout or ''


def _service_running(name):
    """True/False, or None when state can't be determined."""
    if sys.platform == 'win32':
        try:
            return _win_service_get(name).status() == 'running'
        except _NoSuchService:
            return False  # a watched service that doesn't exist is down
        except Exception:
            return None
    if sys.platform == 'darwin':
        # launchctl list <label> → rc 0 iff the job is loaded. Loaded-but-idle
        # on-demand jobs read as "running" — acceptable for v1 server watching.
        rc = _run_cmd(['launchctl', 'list', name], timeout=10)
        return rc == 0
    # Linux
    rc = _run_cmd(['systemctl', 'is-active', '--quiet', name], timeout=10)
    return rc == 0


# Look slightly further back than one scan so nothing slips between scans;
# _transition deduplicates overlap (still-firing conditions don't re-emit).
_EVENTLOG_WINDOW_SECONDS = 2 * config.SERVER_HEALTH_INTERVAL


def _eventlog_errors():
    """Windows: [{'source','count'}, ...] of Error/Critical events in the
    recent window (top 5 providers). [] = clean. None = couldn't read.
    Non-Windows: always [] (macOS/Linux log scanning deferred — see spec)."""
    if sys.platform != 'win32':
        return []
    ps = ("Get-WinEvent -FilterHashtable @{LogName=@('System','Application');Level=@(1,2);"
          f"StartTime=(Get-Date).AddSeconds(-{_EVENTLOG_WINDOW_SECONDS})}} "
          "-MaxEvents 50 -ErrorAction SilentlyContinue | "
          "Select-Object -ExpandProperty ProviderName")
    code, out = _run_output(['powershell', '-NoProfile', '-Command', ps], timeout=25)
    if code != 0:
        return None
    providers = [line.strip() for line in out.splitlines() if line.strip()]
    counts = {}
    for p in providers:
        counts[p] = counts.get(p, 0) + 1
    top = sorted(counts.items(), key=lambda kv: -kv[1])[:5]
    return [{'source': s, 'count': c} for s, c in top]


def _reboot_pending():
    """Windows: registry says a reboot is pending. None = unsupported platform."""
    if sys.platform != 'win32':
        return None
    try:
        import winreg
        for path in (
            r'SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending',
            r'SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired',
        ):
            try:
                winreg.CloseKey(winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, path))
                return True  # key exists → reboot pending
            except FileNotFoundError:
                continue
        return False
    except Exception:
        return None


def _updates_stale():
    """macOS: softwareupdate has pending items. None on Windows — Windows
    Update counts are slow/unreliable headless (established in diagnose.py);
    deliberate v1 omission. None on Linux (deferred)."""
    if sys.platform == 'win32':
        return None
    if sys.platform == 'darwin':
        # 60s: this is an hourly background probe; 25s chronically times out
        # on slow networks so give it more headroom.
        code, out = _run_output(['softwareupdate', '--list'], timeout=60)
        if code != 0:
            return None
        return out.lower().count('* label') > 0
    return None


def _disk_low():
    """System drive at/above DISK_LOW_PCT used → {'drive','percent'}; below → False;
    error → None. System drive is %SystemDrive% on Windows, '/' elsewhere."""
    try:
        import psutil
        if sys.platform == 'win32':
            label = os.environ.get('SystemDrive', 'C:')
            path = label + '\\'
        else:
            label = '/'
            path = '/'
        pct = psutil.disk_usage(path).percent
        if pct >= DISK_LOW_PCT:
            return {'drive': label, 'percent': int(pct)}
        return False
    except Exception:
        return None


def _apppool_stopped():
    """Windows/IIS: list of app pool names in the Stopped state. [] if IIS is
    absent (no appcmd) or none stopped. None on read error."""
    if sys.platform != 'win32':
        return []
    appcmd = os.path.join(os.environ.get('SystemRoot', r'C:\Windows'),
                          'system32', 'inetsrv', 'appcmd.exe')
    if not os.path.exists(appcmd):
        return []  # IIS not installed
    code, out = _run_output([appcmd, 'list', 'apppools'], timeout=15)
    if code != 0:
        return None
    stopped = []
    for line in out.splitlines():
        if 'state:Stopped' in line:
            m = re.search(r'APPPOOL\s+"([^"]+)"', line)
            if m:
                stopped.append(m.group(1))
    return stopped


def _iis_wedged():
    """True iff W3SVC is running but IIS accepts no TCP connection on :80 or :443.
    False off Windows / W3SVC not running / a port is open. None on error.
    Note: probes loopback only — IIS bound exclusively to a non-standard port or a
    non-loopback IP would false-positive as wedged (accepted; the signal is approval-gated)."""
    if sys.platform != 'win32':
        return False
    try:
        try:
            running = _win_service_get('W3SVC').status() == 'running'
        except _NoSuchService:
            return False  # IIS not installed
        if not running:
            return False  # service down is service_down territory, not wedged
        import socket
        for port in IIS_PROBE_PORTS:
            try:
                with socket.create_connection(('127.0.0.1', port), timeout=IIS_PROBE_TIMEOUT):
                    return False  # something is serving — not wedged
            except OSError:
                continue
        return True  # running but neither port accepts → wedged
    except Exception:
        return None


PROBES = {
    'service_running': _service_running,
    'eventlog_errors': _eventlog_errors,
    'reboot_pending': _reboot_pending,
    'updates_stale': _updates_stale,
    'disk_low': _disk_low,
    'apppool_stopped': _apppool_stopped,
    'iis_wedged': _iis_wedged,
}
