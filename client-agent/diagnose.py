"""Structured device diagnosis. Gathers focus-relevant evidence that the AI
reasons over to find root cause — instead of guessing and restarting.

Additive: reuses health_monitor / psutil and does NOT replace the existing
diagnostic actions (list_processes, disk_usage, network_diagnostic). Each probe
is wrapped by _safe(), so one failing probe degrades to null + a note rather
than sinking the whole bundle.
"""
import platform
import re
import socket
import time

import psutil

_IS_WIN = platform.system() == 'Windows'
_IS_MAC = platform.system() == 'Darwin'

FOCUSES = ('performance', 'general', 'app_crash', 'network')


def _os_name():
    return 'win32' if _IS_WIN else 'darwin' if _IS_MAC else platform.system().lower()


def _safe(notes, label, fn):
    """Run a collector; on any failure append a note and return None."""
    try:
        return fn()
    except Exception as e:  # best-effort — a broken probe must not crash the bundle
        notes.append(f'{label}: unavailable ({type(e).__name__}: {e})')
        return None


def _run(argv, timeout=20):
    """Local subprocess helper (independent of action_handler to avoid a
    circular import). Returns (exit_code, stdout, stderr)."""
    import subprocess
    kwargs = {'capture_output': True, 'text': True, 'timeout': timeout, 'shell': False}
    if _IS_WIN:
        kwargs['creationflags'] = 0x08000000  # CREATE_NO_WINDOW
    try:
        r = subprocess.run(argv, **kwargs)
        return r.returncode, (r.stdout or ''), (r.stderr or '')
    except Exception as e:
        return 1, '', str(e)


def _top_processes(n=8, by='cpu'):
    """Top processes by 'cpu' or 'ram'. Primes cpu_percent so values are real."""
    for p in psutil.process_iter():
        try:
            p.cpu_percent(None)
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    time.sleep(0.3)
    procs = []
    for p in psutil.process_iter(['pid', 'name', 'cpu_percent', 'memory_info']):
        try:
            info = p.info
            mi = info.get('memory_info')
            procs.append({
                'pid': info['pid'],
                'name': info.get('name') or '?',
                'cpu': round(info.get('cpu_percent') or 0.0, 1),
                'ramMb': round((mi.rss if mi else 0) / (1024 * 1024), 1),
            })
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    procs.sort(key=lambda x: x['cpu' if by == 'cpu' else 'ramMb'], reverse=True)
    return procs[:n]


def _summarize(focus, evidence):
    """One-line headline of the most notable finding (best-effort, never raises)."""
    try:
        if focus == 'performance':
            top = (evidence.get('topByCpu') or [{}])[0]
            return f"top CPU: {top.get('name', '?')} {top.get('cpu', 0)}% · cpu {evidence.get('cpuPercent')}% ram {evidence.get('ramPercent')}%"
        if focus == 'general':
            crashes = evidence.get('recentCrashes') or {}
            return f"disk {evidence.get('diskPercent')}% used · {crashes.get('count', 0)} recent crashes · uptime {round((evidence.get('uptimeSeconds') or 0)/86400, 1)}d"
        if focus == 'network':
            ext = evidence.get('externalPing') or {}
            return (f"gateway reachable: {evidence.get('gatewayReachable')} · "
                    f"dns: {(evidence.get('dnsResolves') or {}).get('resolved')} · "
                    f"8.8.8.8 loss {ext.get('lossPct')}%")
        if focus == 'app_crash':
            cr = evidence.get('crashReports') or {}
            running = (evidence.get('appRunning') or {}).get('running')
            outdated = (evidence.get('appVersion') or {}).get('outdated')
            return f"running: {running} · {cr.get('count', 0)} crash reports · outdated: {outdated}"
    except Exception:
        pass
    return f'{focus} diagnosis'


def run(focus, app=None):
    notes = []
    if focus == 'performance':
        evidence = _performance(notes)
    elif focus == 'general':
        evidence = _general(notes)
    elif focus == 'network':
        evidence = _network(notes)
    elif focus == 'app_crash':
        if not app:
            evidence, notes = {}, ['app_crash requires an app name']
        else:
            evidence = _app_crash(app, notes)
    else:
        return {
            'focus': focus, 'os': _os_name(), 'collectedAt': int(time.time()),
            'summary': f'focus "{focus}" not yet available', 'evidence': {},
            'notes': [f'{focus} focus arrives in a later stage'],
        }
    return {
        'focus': focus, 'os': _os_name(), 'collectedAt': int(time.time()),
        'summary': _summarize(focus, evidence), 'evidence': evidence, 'notes': notes,
    }


def _uptime_seconds():
    """Seconds since last boot."""
    return int(time.time() - psutil.boot_time())


def _dedupe(items):
    """Order-preserving dedupe of a list of strings (drops empties)."""
    seen, out = set(), []
    for it in items:
        it = (it or '').strip()
        if it and it not in seen:
            seen.add(it)
            out.append(it)
    return out


def _startup_items():
    """Best-effort autostart entries. macOS: login items + ~/Library/LaunchAgents.
    Windows: HKCU + HKLM Run keys + per-user/all-users Startup folders."""
    items = []
    if _IS_WIN:
        for hive in (r'HKCU\Software\Microsoft\Windows\CurrentVersion\Run',
                     r'HKLM\Software\Microsoft\Windows\CurrentVersion\Run'):
            code, out, _ = _run(['reg', 'query', hive])
            if code != 0:
                continue
            for line in out.splitlines():
                line = line.strip()
                # value rows look like: "Name    REG_SZ    C:\path\app.exe"
                # split on the *type* token (whitespace-bounded REG_xxx) so a
                # value name that itself contains "REG_" isn't truncated.
                if line and not line.upper().startswith('HKEY') and re.search(r'\s+REG_\w+\s+', line):
                    items.append(re.split(r'\s+REG_\w+\s+', line, maxsplit=1)[0].strip())
        code, out, _ = _run(['powershell', '-NoProfile', '-Command',
                             "Get-ChildItem ([Environment]::GetFolderPath('Startup')),"
                             "([Environment]::GetFolderPath('CommonStartup')) "
                             "-ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name"])
        if code == 0:
            items += out.splitlines()
        return _dedupe(items)[:30]
    # macOS: login items (osascript) + ~/Library/LaunchAgents plist basenames
    code, out, _ = _run(['osascript', '-e',
                         'tell application "System Events" to get the name of every login item'])
    if code == 0:
        items += out.split(',')
    code, out, _ = _run(['bash', '-c', 'ls -1 ~/Library/LaunchAgents/*.plist 2>/dev/null'])
    if code == 0:
        items += [l.split('/')[-1].replace('.plist', '') for l in out.splitlines()]
    return _dedupe(items)[:30]


def _recent_installs(days=14):
    """Best-effort apps installed/updated in the last `days`."""
    if _IS_WIN:
        code, out, _ = _run(['powershell', '-NoProfile', '-Command',
                             ("Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | "
                              "Where-Object {$_.InstallDate -and "
                              "[datetime]::ParseExact($_.InstallDate,'yyyyMMdd',$null) -gt (Get-Date).AddDays(-%d)} | "
                              "Select-Object -ExpandProperty DisplayName") % days])
        if code != 0:
            return []
        return [l.strip() for l in out.splitlines() if l.strip()][:20]
    # macOS: /Applications modified in the last `days`
    code, out, _ = _run(['bash', '-c',
                         f"find /Applications -maxdepth 1 -name '*.app' -mtime -{days}"])
    if code != 0:
        return []
    return [l.split('/')[-1].replace('.app', '') for l in out.splitlines() if l.strip()][:20]


def _performance(notes):
    ev = {}
    ev['cpuPercent'] = _safe(notes, 'cpuPercent', lambda: round(psutil.cpu_percent(interval=0.3), 1))
    ev['ramPercent'] = _safe(notes, 'ramPercent', lambda: round(psutil.virtual_memory().percent, 1))
    ev['swapPercent'] = _safe(notes, 'swapPercent', lambda: round(psutil.swap_memory().percent, 1))
    ev['topByCpu'] = _safe(notes, 'topByCpu', lambda: _top_processes(8, 'cpu'))
    ev['topByRam'] = _safe(notes, 'topByRam', lambda: _top_processes(8, 'ram'))
    up = _safe(notes, 'uptime', _uptime_seconds)
    ev['uptimeSeconds'] = up
    ev['rebootSuggested'] = bool(up is not None and up > 7 * 86400)
    ev['recentInstalls'] = _safe(notes, 'recentInstalls', _recent_installs)
    ev['startupItems'] = _safe(notes, 'startupItems', _startup_items)
    return ev


_DISK_ROOT = 'C:\\' if _IS_WIN else '/'


def _recent_crashes():
    """Best-effort recent app crashes (last ~24h)."""
    if _IS_WIN:
        code, out, _ = _run(['powershell', '-NoProfile', '-Command',
                             ("Get-WinEvent -FilterHashtable @{LogName='Application';Level=2;"
                              "StartTime=(Get-Date).AddDays(-1)} -MaxEvents 20 -ErrorAction SilentlyContinue | "
                              "Select-Object -ExpandProperty ProviderName")], timeout=25)
        apps = [l.strip() for l in out.splitlines() if l.strip()] if code == 0 else []
        return {'count': len(apps), 'apps': sorted(set(apps))[:10]}
    code, out, _ = _run(['bash', '-c',
                         "find ~/Library/Logs/DiagnosticReports -maxdepth 1 "
                         "\\( -name '*.crash' -o -name '*.ips' \\) -mtime -1 2>/dev/null"], timeout=15)
    files = [l for l in out.splitlines() if l.strip()] if code == 0 else []
    apps = sorted({f.split('/')[-1].split('-')[0].split('_')[0] for f in files})[:10]
    return {'count': len(files), 'apps': apps}


def _stopped_services():
    """Best-effort: auto-start services that aren't running."""
    if _IS_WIN:
        code, out, _ = _run(['powershell', '-NoProfile', '-Command',
                             ("Get-Service | Where-Object {$_.StartType -eq 'Automatic' -and "
                              "$_.Status -ne 'Running'} | Select-Object -ExpandProperty Name")], timeout=20)
        return [l.strip() for l in out.splitlines() if l.strip()][:15] if code == 0 else []
    # macOS: launchctl jobs with a non-zero last exit status
    code, out, _ = _run(['bash', '-c', "launchctl list | awk 'NR>1 && $2!=0 && $2!=\"-\" {print $3}'"], timeout=15)
    return [l.strip() for l in out.splitlines() if l.strip()][:15] if code == 0 else []


def _security_snapshot():
    """Point-in-time firewall / AV / updates posture (best-effort; distinct from
    the continuous security_monitor scanner)."""
    snap = {}
    if _IS_WIN:
        code, out, _ = _run(['netsh', 'advfirewall', 'show', 'allprofiles', 'state'])
        snap['firewall'] = 'on' if (code == 0 and 'on' in out.lower()) else 'off/unknown'
        code, out, _ = _run(['powershell', '-NoProfile', '-Command',
                             "(Get-MpComputerStatus).AntivirusEnabled"], timeout=15)
        snap['antivirus'] = 'on' if (code == 0 and 'true' in out.lower()) else 'off/unknown'
        snap['updatesPending'] = None  # Windows Update count is slow/unreliable headless — omit in v1
    else:
        code, out, _ = _run(['/usr/libexec/ApplicationFirewall/socketfilterfw', '--getglobalstate'])
        snap['firewall'] = 'on' if (code == 0 and 'enabled' in out.lower()) else 'off/unknown'
        snap['antivirus'] = 'n/a (macOS)'
        code, out, _ = _run(['softwareupdate', '--list'], timeout=25)
        snap['updatesPending'] = (out.lower().count('* label') if code == 0 else None)
    return snap


def _general(notes):
    ev = {}
    ev['topByCpu'] = _safe(notes, 'topByCpu', lambda: _top_processes(5, 'cpu'))
    disk = _safe(notes, 'disk', lambda: psutil.disk_usage(_DISK_ROOT))
    ev['diskPercent'] = round(disk.percent, 1) if disk else None
    ev['diskFreeGb'] = round(disk.free / (1024 ** 3), 1) if disk else None
    up = _safe(notes, 'uptime', _uptime_seconds)
    ev['uptimeSeconds'] = up
    ev['rebootSuggested'] = bool(up is not None and up > 7 * 86400)
    ev['recentCrashes'] = _safe(notes, 'recentCrashes', _recent_crashes)
    ev['stoppedServices'] = _safe(notes, 'stoppedServices', _stopped_services)
    ev['security'] = _safe(notes, 'security', _security_snapshot)
    return ev


# --- network focus ---

def _ping(host, count=3):
    """Best-effort ping. Returns {reachable, avgMs, lossPct}; avg/loss may be
    None if the OS output doesn't parse. reachable is just exit-code 0."""
    if _IS_WIN:
        argv = ['ping', '-n', str(count), '-w', '1500', host]
    else:
        argv = ['ping', '-c', str(count), host]
    code, out, _ = _run(argv, timeout=12)
    loss = None
    m = re.search(r'([\d.]+)%\s*packet loss', out)          # macOS
    if not m:
        m = re.search(r'\((\d+)%\s*loss\)', out)            # Windows
    if m:
        loss = float(m.group(1))
    avg = None
    m = re.search(r'=\s*[\d.]+/([\d.]+)/', out)             # macOS min/avg/max
    if not m:
        m = re.search(r'Average\s*=\s*(\d+)\s*ms', out)     # Windows
    if m:
        avg = float(m.group(1))
    return {'reachable': code == 0, 'avgMs': avg, 'lossPct': loss}


def _interfaces():
    """Active interfaces with up/down + first IPv4 (psutil; up interfaces first)."""
    stats = psutil.net_if_stats()
    addrs = psutil.net_if_addrs()
    result = []
    for name, st in stats.items():
        ipv4 = None
        for a in addrs.get(name, []):
            if a.family == socket.AF_INET:
                ipv4 = a.address
                break
        result.append({'name': name, 'up': bool(st.isup), 'ipv4': ipv4})
    result.sort(key=lambda x: (not x['up'], x['name']))
    return result[:12]


def _default_gateway():
    """Best-effort default-route gateway IP, or None."""
    if _IS_WIN:
        code, out, _ = _run(['powershell', '-NoProfile', '-Command',
                             "(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | "
                             "Sort-Object RouteMetric | Select-Object -First 1 -ExpandProperty NextHop)"])
    else:
        code, out, _ = _run(['bash', '-c',
                             "route -n get default 2>/dev/null | awk '/gateway:/ {print $2}'"])
    gw = out.strip().splitlines()[0].strip() if (code == 0 and out.strip()) else None
    if not gw or gw == '0.0.0.0':  # 0.0.0.0 NextHop = on-link / no real gateway
        return None
    return gw


def _dns_resolves(host='cloudflare.com'):
    """Best-effort DNS resolution for a known-good host, bounded to 5s via a
    worker thread — avoids mutating the process-global socket default timeout in
    this long-lived, multi-threaded agent."""
    import concurrent.futures

    def _resolve():
        infos = socket.getaddrinfo(host, None)
        return sorted({i[4][0] for i in infos})

    ex = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    try:
        ips = ex.submit(_resolve).result(timeout=5)
        return {'host': host, 'resolved': True, 'addresses': ips[:5]}
    except Exception:
        return {'host': host, 'resolved': False, 'addresses': []}
    finally:
        ex.shutdown(wait=False)


def _recent_net_changes():
    """Best-effort point-in-time net state: current Wi-Fi SSID. Change history is
    not tracked (would require log scraping); the AI is told so via the note."""
    ssid = None
    if _IS_WIN:
        code, out, _ = _run(['netsh', 'wlan', 'show', 'interfaces'])
        if code == 0:
            for line in out.splitlines():
                s = line.strip()
                if s.lower().startswith('ssid') and 'bssid' not in s.lower():
                    ssid = (s.split(':', 1)[1].strip() or None) if ':' in s else None
                    break
    else:
        code, out, _ = _run(['networksetup', '-getairportnetwork', 'en0'])
        if code == 0 and ':' in out:
            ssid = out.split(':', 1)[1].strip() or None
    return {'currentWifi': ssid, 'note': 'point-in-time; change history not tracked'}


def _network(notes):
    ev = {}
    ev['interfaces'] = _safe(notes, 'interfaces', _interfaces)
    gw = _safe(notes, 'gateway', _default_gateway)
    ev['defaultGateway'] = gw
    ev['gatewayReachable'] = _safe(notes, 'gatewayReachable',
                                   lambda: _ping(gw)['reachable'] if gw else False)
    ev['dnsResolves'] = _safe(notes, 'dnsResolves', _dns_resolves)
    ev['externalPing'] = _safe(notes, 'externalPing', lambda: _ping('8.8.8.8'))
    ev['recentNetChanges'] = _safe(notes, 'recentNetChanges', _recent_net_changes)
    return ev


# --- app_crash focus ---

def _app_running(app):
    """Processes whose name contains `app` (case-insensitive)."""
    needle = app.lower()
    matches = []
    for p in psutil.process_iter(['pid', 'name']):
        try:
            nm = p.info.get('name') or ''
            if needle in nm.lower():
                matches.append({'pid': p.info['pid'], 'name': nm})
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    return {'running': len(matches) > 0, 'processes': matches[:10]}


def _crash_reports(app):
    """Best-effort recent crash reports referencing `app` (last 7 days)."""
    safe = ''.join(c for c in app if c.isalnum() or c in ' ._-').strip()
    if _IS_WIN:
        ps = ("Get-WinEvent -FilterHashtable @{LogName='Application';Level=2;"
              "StartTime=(Get-Date).AddDays(-7)} -MaxEvents 80 -ErrorAction SilentlyContinue | "
              "Where-Object {$_.Message -like '*%s*' -or $_.ProviderName -like '*%s*'} | "
              "Select-Object -First 5 | "
              "ForEach-Object { \"$($_.TimeCreated)|$($_.ProviderName)\" }") % (safe, safe)
        code, out, _ = _run(['powershell', '-NoProfile', '-Command', ps], timeout=25)
        rows = [l.strip() for l in out.splitlines() if l.strip()] if code == 0 else []
        recent = [r.split('|', 1)[0] + (' (' + r.split('|', 1)[1] + ')' if '|' in r else '') for r in rows]
        return {'count': len(recent), 'recent': recent[:5]}
    code, out, _ = _run(['bash', '-c',
                         'find ~/Library/Logs/DiagnosticReports -maxdepth 1 -mtime -7 '
                         f'-iname "*{safe}*" \\( -name "*.crash" -o -name "*.ips" \\) 2>/dev/null'],
                        timeout=12)
    files = [l.split('/')[-1] for l in out.splitlines() if l.strip()] if code == 0 else []
    return {'count': len(files), 'recent': sorted(files, reverse=True)[:5]}


def _app_version_status(app):
    """Reuse inventory's outdated detection for `app` (substring name match)."""
    import inventory
    needle = app.lower()
    for a in inventory.scan_installed_apps():
        if needle in (a.get('name') or '').lower():
            return {'version': a.get('version'),
                    'outdated': bool(a.get('outdated')),
                    'latestVersion': a.get('latestVersion')}
    return {'version': None, 'outdated': None, 'latestVersion': None,
            'note': 'app not found in inventory'}


def _recent_errors(app):
    """Best-effort recent log lines mentioning `app` (kept light to stay snappy)."""
    safe = ''.join(c for c in app if c.isalnum() or c in ' ._-').strip()
    if _IS_WIN:
        ps = ("Get-WinEvent -FilterHashtable @{LogName='Application';Level=2,3;"
              "StartTime=(Get-Date).AddHours(-24)} -MaxEvents 60 -ErrorAction SilentlyContinue | "
              "Where-Object {$_.Message -like '*%s*'} | Select-Object -First 5 -ExpandProperty Message") % safe
        code, out, _ = _run(['powershell', '-NoProfile', '-Command', ps], timeout=20)
        return [l.strip()[:200] for l in out.splitlines() if l.strip()][:5] if code == 0 else []
    code, out, _ = _run(['bash', '-c',
                         f'log show --last 15m --style compact 2>/dev/null | grep -i -- "{safe}" | tail -5'],
                        timeout=20)
    return [l.strip()[:200] for l in out.splitlines() if l.strip()][:5] if code == 0 else []


def _app_crash(app, notes):
    ev = {}
    ev['appRunning'] = _safe(notes, 'appRunning', lambda: _app_running(app))
    disk = _safe(notes, 'disk', lambda: psutil.disk_usage(_DISK_ROOT))
    ev['diskFreeGb'] = round(disk.free / (1024 ** 3), 1) if disk else None
    # The three slow shell-outs (crash log, inventory winget/brew, recent log
    # lines) are independent — run them concurrently so worst-case wall time is
    # the slowest single probe (~30s) rather than their sum (~75s), keeping the
    # synchronous diagnose inside the server's wait:true (~60s) window. Each runs
    # under _safe, so a failure degrades to null + a note (notes.append is
    # GIL-safe).
    import concurrent.futures
    probes = {
        'crashReports': lambda: _crash_reports(app),
        'appVersion': lambda: _app_version_status(app),
        'recentErrors': lambda: _recent_errors(app),
    }
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as exr:
        futures = {key: exr.submit(_safe, notes, key, fn) for key, fn in probes.items()}
        for key, fut in futures.items():
            ev[key] = fut.result()
    return ev
