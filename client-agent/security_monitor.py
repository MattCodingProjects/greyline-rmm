"""
Security monitor — state-based alerting.
Each issue fires ONCE when it appears, and can only fire again if it
first clears. CPU/RAM/disk alerts require sustained high readings across
multiple consecutive scans before firing.

Supports both Windows and macOS. Platform-specific checks use native
tools: winreg/WMI on Windows, socketfilterfw/softwareupdate on macOS.
"""
import sys
import os
import subprocess
import psutil
import logging
import time
import json
from pathlib import Path
from datetime import datetime, timezone, timedelta

_IS_WINDOWS = sys.platform == 'win32'
_IS_MACOS = sys.platform == 'darwin'

try:
    import winreg
    _WINREG_AVAILABLE = True
except ImportError:
    _WINREG_AVAILABLE = False

logger = logging.getLogger(__name__)

# Configurable alert thresholds — can be updated dynamically via server config_update
_thresholds = {
    'disk': 90.0,
    'update_stale_days': 30,
}

def update_thresholds(new_thresholds: dict):
    """Called when the server pushes new config."""
    key_map = {
        'disk': 'disk',
        'updateStaleDays': 'update_stale_days',
    }
    for server_key, local_key in key_map.items():
        if server_key in new_thresholds:
            _thresholds[local_key] = float(new_thresholds[server_key])
    logger.info('Thresholds updated: %s', _thresholds)

# How many consecutive scans a condition must be true before alerting
SUSTAINED_SCANS_REQUIRED = 3  # ~90 seconds at 30s scan interval

# Windows pseudo-processes that should never trigger alerts
EXCLUDED_PROCESSES = {
    'system idle process', 'system', 'registry', 'memory compression',
    'secure system', 'smss.exe', 'csrss.exe',
}

# Known-bad process names (lowercase)
KNOWN_BAD_PROCESSES = {
    'mimikatz.exe', 'meterpreter.exe', 'nc.exe', 'ncat.exe',
    'psexec.exe', 'procdump.exe', 'wce.exe', 'pwdump.exe',
    'fgdump.exe', 'lazagne.exe', 'sharpdump.exe',
    'covenant.exe', 'empire.exe', 'cobaltstrike.exe',
}

# Tracks which condition keys are currently "active" (alert already sent)
_active: dict = {}

# Tracks consecutive scan counts for sustained conditions
# { key: int }
_strike_count: dict = {}


def _transition(key: str, is_bad: bool, alert: dict, sustained: bool = False) -> list:
    """
    Fire an alert only when a condition transitions from OK → bad.
    If sustained=True, the condition must be bad for SUSTAINED_SCANS_REQUIRED
    consecutive scans before the alert fires.
    Clears state when condition resolves so it can fire again if it returns.
    """
    if is_bad:
        if sustained:
            _strike_count[key] = _strike_count.get(key, 0) + 1
            if _strike_count[key] < SUSTAINED_SCANS_REQUIRED:
                return []  # Not sustained enough yet
        if key not in _active:
            _active[key] = True
            return [alert]
    else:
        _active.pop(key, None)
        _strike_count.pop(key, None)
    return []


# ── Individual checks ──────────────────────────────────────────────────────

def _check_firewall() -> list:
    if _IS_WINDOWS:
        return _check_firewall_windows()
    if _IS_MACOS:
        return _check_firewall_macos()
    return []


def _check_firewall_windows() -> list:
    if not _WINREG_AVAILABLE:
        return []
    alerts = []
    profiles = {
        'Domain':  r'SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\DomainProfile',
        'Private': r'SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\StandardProfile',
        'Public':  r'SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\PublicProfile',
    }
    for name, path in profiles.items():
        try:
            key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, path)
            enabled, _ = winreg.QueryValueEx(key, 'EnableFirewall')
            winreg.CloseKey(key)
            alerts += _transition(
                f'firewall_{name}',
                not enabled,
                {
                    'severity': 'CRITICAL',
                    'type': 'Firewall Disabled',
                    'detail': f'Windows Firewall is OFF for the {name} profile',
                }
            )
        except Exception:
            pass
    return alerts


def _check_firewall_macos() -> list:
    try:
        result = subprocess.run(
            ['/usr/libexec/ApplicationFirewall/socketfilterfw', '--getglobalstate'],
            capture_output=True, text=True, timeout=10,
        )
        enabled = 'enabled' in result.stdout.lower()
        return _transition(
            'firewall_macos',
            not enabled,
            {
                'severity': 'CRITICAL',
                'type': 'Firewall Disabled',
                'detail': 'macOS Application Firewall is OFF',
            }
        )
    except Exception as e:
        logger.debug('macOS firewall check skipped: %s', e)
    return []


def _check_antivirus() -> list:
    if _IS_WINDOWS:
        return _check_antivirus_windows()
    if _IS_MACOS:
        return _check_antivirus_macos()
    return []


def _check_antivirus_windows() -> list:
    try:
        import wmi
        c = wmi.WMI(namespace='root\\SecurityCenter2')
        products = c.AntiVirusProduct()
        active = [p for p in products if int(p.productState) & 0x1000]
        return _transition(
            'antivirus',
            len(active) == 0,
            {
                'severity': 'CRITICAL',
                'type': 'Antivirus Not Active',
                'detail': 'No active antivirus detected — device may be unprotected',
            }
        )
    except Exception as e:
        logger.debug('AV check skipped: %s', e)
    return []


def _check_antivirus_macos() -> list:
    alerts = []
    # Check Gatekeeper (macOS equivalent of "is security enforcement active")
    try:
        result = subprocess.run(
            ['spctl', '--status'],
            capture_output=True, text=True, timeout=10,
        )
        disabled = 'disabled' in result.stdout.lower()
        alerts += _transition(
            'gatekeeper',
            disabled,
            {
                'severity': 'CRITICAL',
                'type': 'Gatekeeper Disabled',
                'detail': 'macOS Gatekeeper is disabled — unsigned apps can run without warnings',
            }
        )
    except Exception as e:
        logger.debug('Gatekeeper check skipped: %s', e)

    # Check XProtect is present and recent
    try:
        import os
        xprotect_path = '/Library/Apple/System/Library/CoreServices/XProtect.bundle'
        if not os.path.exists(xprotect_path):
            alerts += _transition(
                'xprotect',
                True,
                {
                    'severity': 'WARNING',
                    'type': 'XProtect Not Found',
                    'detail': 'macOS XProtect malware definitions bundle is missing',
                }
            )
        else:
            _transition('xprotect', False, {})
    except Exception as e:
        logger.debug('XProtect check skipped: %s', e)

    return alerts


def _check_processes() -> list:
    alerts = []
    bad_procs = {}

    for proc in psutil.process_iter(['pid', 'name']):
        try:
            name = proc.info['name'] or ''
            name_lower = name.lower()

            if name_lower in EXCLUDED_PROCESSES:
                continue

            if name_lower in KNOWN_BAD_PROCESSES:
                bad_procs[name_lower] = (name, proc.info['pid'])

        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass

    # Bad processes — fire immediately, no sustained requirement
    all_bad_keys = set(f'bad_proc_{k}' for k in bad_procs)
    for name_lower, (name, pid) in bad_procs.items():
        alerts += _transition(
            f'bad_proc_{name_lower}',
            True,
            {
                'severity': 'CRITICAL',
                'type': 'Malware Process Detected',
                'detail': f'Known-malicious process running: {name} (PID {pid})',
            }
        )
    for key in [k for k in _active if k.startswith('bad_proc_')]:
        if key not in all_bad_keys:
            _active.pop(key, None)

    return alerts


def _check_system_load() -> list:
    alerts = []

    # Disk — no need for sustained, disk space doesn't fluctuate
    _disk_path = 'C:\\' if _IS_WINDOWS else '/'
    _disk_label = 'C: drive' if _IS_WINDOWS else 'Startup disk'
    disk = psutil.disk_usage(_disk_path)
    alerts += _transition(
        'low_disk',
        disk.percent >= _thresholds['disk'],
        {
            'severity': 'WARNING',
            'type': 'Disk Almost Full',
            'detail': f'{_disk_label} {disk.percent:.1f}% full — only {disk.free // (1024**3)} GB remaining',
        }
    )

    return alerts


# macOS `softwareupdate --list` contacts Apple's servers and takes many
# seconds of CPU + network; polling it every SECURITY_INTERVAL (30s) is a
# major battery drain for a signal measured in days. Throttle to once/24h
# (same pattern as _SHUTDOWN_SCAN_INTERVAL_SEC). Env-overridable.
_MACOS_UPDATE_CHECK_INTERVAL = int(os.getenv('MACOS_UPDATE_CHECK_INTERVAL', str(24 * 60 * 60)))
_last_macos_update_scan_at = 0.0


def _check_os_updates() -> list:
    if _IS_WINDOWS:
        return _check_os_updates_windows()
    if _IS_MACOS:
        return _check_os_updates_macos()
    return []


def _check_os_updates_windows() -> list:
    try:
        result = subprocess.run(
            ['powershell', '-NoProfile', '-Command',
             '(Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 1).InstalledOn | Get-Date -Format "o"'],
            capture_output=True, text=True, timeout=15,
            creationflags=0x08000000
        )
        date_str = result.stdout.strip()
        if not date_str:
            return []
        from datetime import datetime, timezone
        last_update = datetime.fromisoformat(date_str.replace('Z', '+00:00'))
        days_ago = (datetime.now(timezone.utc) - last_update).days
        return _transition(
            'os_updates',
            days_ago >= int(_thresholds['update_stale_days']),
            {
                'severity': 'WARNING',
                'type': 'Windows Updates Overdue',
                'detail': f'Last Windows update was {days_ago} days ago — device may be missing security patches',
            }
        )
    except Exception as e:
        logger.debug('Update check skipped: %s', e)
    return []


def _check_os_updates_macos(now=None) -> list:
    global _last_macos_update_scan_at
    if now is None:
        now = time.time()
    # The `> 0` first-call clause is deliberate, not a typo: it guarantees the
    # check runs on the first call after (re)start regardless of the `now`
    # magnitude (e.g. a small synthetic `now` in tests, or an unusual real
    # clock value right after boot) — unlike _SHUTDOWN_SCAN_INTERVAL_SEC's
    # guard, which has no such clause. Don't "simplify" this away, or the
    # first post-restart check silently gets throttled for a full interval.
    if _last_macos_update_scan_at > 0 and now - _last_macos_update_scan_at < _MACOS_UPDATE_CHECK_INTERVAL:
        return []
    try:
        result = subprocess.run(
            ['softwareupdate', '--list'],
            capture_output=True, text=True, timeout=30,
        )
        # Only stamp the throttle once the subprocess call has actually
        # succeeded — if it raises (e.g. no network yet right after a laptop
        # wakes from sleep, or the 30s timeout), leave the timestamp alone so
        # the next security cycle retries immediately instead of waiting a
        # full _MACOS_UPDATE_CHECK_INTERVAL for a check that never ran.
        _last_macos_update_scan_at = now
        output = result.stdout + result.stderr
        # "No new software available." means up to date
        if 'no new software available' in output.lower():
            return _transition('os_updates', False, {})
        # Count pending updates
        pending = [l for l in output.splitlines() if l.strip().startswith('*')]
        return _transition(
            'os_updates',
            len(pending) > 0,
            {
                'severity': 'WARNING',
                'type': 'macOS Updates Available',
                'detail': f'{len(pending)} software update{"s" if len(pending) != 1 else ""} pending — device may be missing security patches',
            }
        )
    except Exception as e:
        logger.debug('macOS update check skipped: %s', e)
    return []


# ── Unexpected shutdowns (Windows only) ────────────────────────────────────
# Detects Kernel-Power 41 (unexpected reboot/crash/power loss) and
# EventLog 6008 (dirty shutdown). Each new event fires its own alert.
# Persists last-reported timestamp so we don't re-alert across agent restarts.

_SHUTDOWN_SCAN_INTERVAL_SEC = 300
_last_shutdown_scan_at = 0.0

# Events younger than this are held back from both alerting and the
# watermark: BugCheck 1001 can be logged minutes after Kernel-Power 41 (WER
# dump finalization needs time), and the first scan after service start runs
# immediately. Without a hold-back, a scan landing between the two events
# would alert on the orphaned 41 and advance the watermark past it, then the
# next scan would see the orphaned 1001 and emit a second, differently-
# worded alert for the same BSOD. Matches the 2-minute pairing window in
# _build_shutdown_alerts, so anything held back today is still eligible to
# pair on the next scan.
_SHUTDOWN_HOLD_BACK_SEC = 120


def _shutdown_state_path() -> Path:
    """Where the shutdown watermark is persisted.

    A PyInstaller ONEFILE build resolves `__file__` inside the per-process
    `_MEIPASS` temp dir, which is deleted at process exit — so on a frozen
    Windows agent, `Path(__file__).parent` is not durable across restarts
    and every service restart would fall back to the `now - 7 days` default,
    replaying up to a week of shutdown history. Use the same durable
    ProgramData state dir the installer already creates (see CONFIG_DIR in
    windows_install.py) instead. Dev runs and macOS are unaffected.
    """
    if _IS_WINDOWS and getattr(sys, 'frozen', False):
        program_data = os.environ.get('PROGRAMDATA', r'C:\ProgramData')
        return Path(program_data) / 'Greyline' / '.shutdown_state.json'
    return Path(__file__).parent / '.shutdown_state.json'


def _load_last_shutdown_ts() -> datetime:
    try:
        data = json.loads(_shutdown_state_path().read_text())
        return datetime.fromisoformat(data['last_ts'])
    except Exception:
        return datetime.now(timezone.utc) - timedelta(days=7)


def _save_last_shutdown_ts(ts: datetime) -> None:
    try:
        _shutdown_state_path().write_text(json.dumps({'last_ts': ts.isoformat()}))
    except Exception as e:
        logger.debug('Failed to persist shutdown state: %s', e)


def _parse_shutdown_lines(stdout, since, now=None):
    """Parse the shutdown-scan PowerShell output into (events, latest_ts).

    Each event is (ts, event_id, fields) where fields holds the id-specific
    extra columns (empty for legacy/guarded lines). Malformed lines, bad
    timestamps, and rows at/before the watermark are skipped. id-1001 lines
    end with a dump path that may contain '|', so their tail is split at
    most once — the path can never shift fields.

    Events younger than `_SHUTDOWN_HOLD_BACK_SEC` (relative to `now`, which
    defaults to the real current time) are excluded entirely — not added to
    `events`, and they do not advance `latest_ts` — so they are re-queried
    complete (with their pairing companion) on the next scan. See
    `_SHUTDOWN_HOLD_BACK_SEC` for why.
    """
    if now is None:
        now = datetime.now(timezone.utc)
    events = []
    latest_ts = since
    for line in (stdout or '').strip().splitlines():
        head = line.strip().split('|', 2)
        if len(head) < 2:
            continue
        try:
            event_ts = datetime.fromisoformat(head[0].replace('Z', '+00:00'))
        except ValueError:
            continue
        if event_ts <= since:
            continue
        if (now - event_ts).total_seconds() <= _SHUTDOWN_HOLD_BACK_SEC:
            continue
        eid = head[1]
        rest = head[2] if len(head) > 2 else ''
        if eid == '1001':
            fields = rest.split('|', 1) if rest else []
        else:
            fields = rest.split('|') if rest else []
        events.append((event_ts, eid, fields))
        if event_ts > latest_ts:
            latest_ts = event_ts
    return events, latest_ts


def _build_shutdown_alerts(events):
    """Collapse events within 2 minutes into one alert per shutdown."""
    events = sorted(events, key=lambda e: e[0])
    alerts = []
    used = [False] * len(events)
    for i, (ts, eid, fields) in enumerate(events):
        if used[i]:
            continue
        used[i] = True
        group = [(eid, fields)]
        for j in range(i + 1, len(events)):
            if used[j]:
                continue
            if (events[j][0] - ts).total_seconds() > 120:
                break
            used[j] = True
            group.append((events[j][1], events[j][2]))
        when = ts.astimezone().strftime('%Y-%m-%d %H:%M').strip()
        alerts.append({
            'severity': 'WARNING',
            'type': 'Unexpected Shutdown',
            'detail': _shutdown_detail(when, group),
        })
    return alerts


# Common bugcheck (BSOD) stop codes → symbolic names. Unknown codes render as
# hex only — this is a convenience label, not an exhaustive registry.
_BUGCHECK_NAMES = {
    0x0A: 'IRQL_NOT_LESS_OR_EQUAL',
    0x1A: 'MEMORY_MANAGEMENT',
    0x1E: 'KMODE_EXCEPTION_NOT_HANDLED',
    0x24: 'NTFS_FILE_SYSTEM',
    0x3B: 'SYSTEM_SERVICE_EXCEPTION',
    0x50: 'PAGE_FAULT_IN_NONPAGED_AREA',
    0x7A: 'KERNEL_DATA_INPAGE_ERROR',
    0x7B: 'INACCESSIBLE_BOOT_DEVICE',
    0x7E: 'SYSTEM_THREAD_EXCEPTION_NOT_HANDLED',
    0x8E: 'KERNEL_MODE_EXCEPTION_NOT_HANDLED',
    0x9F: 'DRIVER_POWER_STATE_FAILURE',
    0xA0: 'INTERNAL_POWER_ERROR',
    0xBE: 'ATTEMPTED_WRITE_TO_READONLY_MEMORY',
    0xC2: 'BAD_POOL_CALLER',
    0xC4: 'DRIVER_VERIFIER_DETECTED_VIOLATION',
    0xD1: 'DRIVER_IRQL_NOT_LESS_OR_EQUAL',
    0xEF: 'CRITICAL_PROCESS_DIED',
    0xF4: 'CRITICAL_OBJECT_TERMINATION',
    0xFC: 'ATTEMPTED_EXECUTE_OF_NOEXECUTE_MEMORY',
    0x109: 'CRITICAL_STRUCTURE_CORRUPTION',
    0x116: 'VIDEO_TDR_FAILURE',
    0x124: 'WHEA_UNCORRECTABLE_ERROR',
    0x133: 'DPC_WATCHDOG_VIOLATION',
    0x139: 'KERNEL_SECURITY_CHECK_FAILURE',
    0x13A: 'KERNEL_MODE_HEAP_CORRUPTION',
    0x154: 'UNEXPECTED_STORE_EXCEPTION',
    0x1CA: 'SYNTHETIC_WATCHDOG_TIMEOUT',
}


def _shutdown_detail(when, group):
    """Detail text for one paired shutdown group.

    BSOD info is locale-independent event Properties: Kernel-Power 41 carries
    BugcheckCode + 4 params (code 0 = not a bugcheck: power loss / hard reset);
    BugCheck 1001 carries the bugcheck string + dump path. A guarded/legacy 41
    line (no fields) keeps the original generic text.
    """
    ids = {eid for eid, _ in group}
    code = params = bugcheck_str = dump = None
    for eid, fields in group:
        if eid == '41' and fields:
            try:
                code = int(fields[0])
            except ValueError:
                continue
            if len(fields) >= 5:
                try:
                    params = [int(f) for f in fields[1:5]]
                except ValueError:
                    params = None
        elif eid == '1001' and fields:
            bugcheck_str = fields[0] or None
            if len(fields) > 1 and fields[1].strip():
                dump = fields[1].strip()

    is_bsod = (code is not None and code != 0) or bugcheck_str is not None
    if is_bsod:
        if code is not None and code != 0:
            name = _BUGCHECK_NAMES.get(code)
            label = f'BSOD 0x{code:08X}' + (f' {name}' if name else '')
            if params:
                label += ' (params ' + ', '.join(f'0x{p:x}' for p in params) + ')'
        else:
            label = f'BSOD {bugcheck_str}'
        if dump:
            label += f'; dump: {dump}'
        return f'Unexpected shutdown at {when} - {label}'
    if code == 0:
        return (f'Unexpected shutdown at {when} - power loss, hard reset, or '
                'hang (Kernel-Power 41, no bugcheck)')
    if '41' in ids:
        return (f'Unexpected shutdown at {when} - likely crash, freeze, '
                'power loss, or hard reset (Kernel-Power 41)')
    return f'Dirty shutdown at {when} - system was not shut down cleanly (EventLog 6008)'


def _check_unexpected_shutdowns() -> list:
    global _last_shutdown_scan_at
    if not _IS_WINDOWS:
        return []
    now = time.time()
    if now - _last_shutdown_scan_at < _SHUTDOWN_SCAN_INTERVAL_SEC:
        return []
    _last_shutdown_scan_at = now

    since = _load_last_shutdown_ts()
    # Locale-safe: emit event Properties, never the rendered/localized event
    # message text. 41 -> bugcheck code + 4 params; BugCheck/1001 -> bugcheck
    # string + dump path; guarded lines fall back to 'ts|id' (generic detail).
    ps_script = (
        f"$since=[datetime]::Parse('{since.isoformat()}').ToUniversalTime();"
        "$ev=Get-WinEvent -FilterHashtable @{LogName='System';Id=41,6008;StartTime=$since} -ErrorAction SilentlyContinue;"
        "$bc=Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='BugCheck';Id=1001;StartTime=$since} -ErrorAction SilentlyContinue;"
        "$all=@();if($ev){$all+=$ev};if($bc){$all+=$bc};"
        "$all|Sort-Object TimeCreated|ForEach-Object{"
        "$ts=$_.TimeCreated.ToUniversalTime().ToString('o');"
        "if($_.Id -eq 41 -and $_.Properties.Count -ge 5){"
        "'{0}|41|{1}|{2}|{3}|{4}|{5}' -f $ts,$_.Properties[0].Value,$_.Properties[1].Value,$_.Properties[2].Value,$_.Properties[3].Value,$_.Properties[4].Value"
        "}elseif($_.Id -eq 1001 -and $_.Properties.Count -ge 2){"
        "'{0}|1001|{1}|{2}' -f $ts,$_.Properties[0].Value,$_.Properties[1].Value"
        "}else{'{0}|{1}' -f $ts,$_.Id}}"
    )
    try:
        result = subprocess.run(
            ['powershell', '-NoProfile', '-Command', ps_script],
            capture_output=True, text=True, timeout=20,
            creationflags=0x08000000,
        )
    except Exception as e:
        logger.debug('Shutdown event query failed: %s', e)
        return []

    events, latest_ts = _parse_shutdown_lines(result.stdout, since)
    alerts = _build_shutdown_alerts(events)

    if latest_ts > since:
        _save_last_shutdown_ts(latest_ts)
    return alerts


# ── Public API ─────────────────────────────────────────────────────────────

def scan() -> list:
    """
    Run all checks. Returns only NEW alerts (condition just turned bad).
    CPU and RAM require sustained high readings before alerting.
    Resolved issues can trigger again if they return.
    """
    results = []
    results += _check_firewall()
    results += _check_antivirus()
    results += _check_processes()
    results += _check_system_load()
    results += _check_os_updates()
    results += _check_unexpected_shutdowns()
    return results
