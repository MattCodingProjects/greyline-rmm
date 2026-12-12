"""
Greyline Monitoring Agent
Runs on Windows and macOS client devices, collects system health + security
data, and streams it in real-time to the Greyline admin server via Socket.IO.
"""

import logging
import os
import pathlib
import time
import threading
import urllib.parse
import subprocess
import sys
import requests
import socketio

import config
import health_monitor
import security_monitor
import distress
import server_health_monitor
import backup_agent
import action_handler
import ransomware_monitor
import containment
from sudoers_preflight import install_if_needed as _sudoers_install

# scan_agent is intentionally NOT imported at module top level. scan_agent ->
# scan_engine -> _check_deps() raises ImportError at import time when
# python-nmap isn't installed, and a top-level import would take the whole
# agent process down with it -- one missing optional dependency for a
# dormant, additive feature would silently kill health/security/backup/
# ransomware monitoring too. Instead it's imported lazily, inside the two
# call sites that actually use it (_scan_cycle and on_scan_now's _run),
# each guarded so an unimportable scan_agent degrades scanning to a no-op
# without affecting the rest of the agent.

# Point the ransomware canary registry at the agent state dir (next to .env)
# so it survives the same restarts and upgrades as other persisted state.
try:
    ransomware_monitor._REGISTRY_PATH = os.path.join(
        os.path.dirname(config.CONFIG_PATH), '.greyline-canary-registry.json')
except Exception:
    pass  # keep the module default if CONFIG_PATH is unusable

_log_dir = os.path.dirname(sys.executable if getattr(sys, 'frozen', False) else os.path.abspath(__file__))
_log_file = os.path.join(_log_dir, 'greyline-agent.log')
_handlers = [logging.StreamHandler()]
try:
    _handlers.append(logging.FileHandler(_log_file, encoding='utf-8'))
except Exception:
    pass  # Can't write log file (permissions?); console only
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%H:%M:%S',
    handlers=_handlers,
)
logger = logging.getLogger(__name__)

# ssl_verify=True is the default and must not be disabled — it protects against MITM attacks.
sio = socketio.Client(reconnection=True, reconnection_attempts=0, reconnection_delay=5, ssl_verify=True)

_connected = threading.Event()

# Guards the scan_discovery emit so an enabled-but-unscoped profile announces
# discovered subnets once, not on every scan_loop cycle.
_scan_discovery_emitted = False

# Scheduled-scan cadence enforcement (M14). Without this the agent honored
# `cadence` only as on/off and ignored `hour`, so a 'weekly'/'monthly' cadence
# still scanned every scan_loop wake (SCAN_INTERVAL) — 7x/30x too often — at an
# arbitrary wall-clock time. We track the last scheduled-scan time and require a
# full cadence period to elapse; the configured off-hours `hour` is honored only
# when the poll interval is sub-daily (i.e. it can actually land on that hour).
_CADENCE_PERIOD_S = {'daily': 24 * 60 * 60, 'weekly': 7 * 24 * 60 * 60, 'monthly': 30 * 24 * 60 * 60}
_last_scheduled_scan_at = 0.0


def _scheduled_scan_due(schedule, now, last_run, poll_interval):
    """True iff a scheduled scan should run now: cadence is not 'off', a full
    cadence period has elapsed since the last scheduled scan, and — when the
    poll interval is sub-daily — the current local hour matches the configured
    off-hours `hour`. With a daily-or-coarser poll the exact hour is
    unreachable, so we run when the period is due rather than never."""
    cadence = (schedule or {}).get('cadence', 'off')
    if cadence == 'off':
        return False
    period = _CADENCE_PERIOD_S.get(cadence, _CADENCE_PERIOD_S['daily'])
    if last_run and (now - last_run) < period:
        return False  # cadence period has not yet elapsed
    if poll_interval < 24 * 60 * 60:
        try:
            target_hour = int((schedule or {}).get('hour', 2))
        except (TypeError, ValueError):
            target_hour = 2
        if time.localtime(now).tm_hour != target_hour:
            return False
    return True


def enroll_if_needed():
    """If AGENT_TOKEN is unset, exchange AGENT_KEY for a per-agent token and persist it.

    Returns True if enrollment happened, False if skipped.
    """
    import config
    if config.AGENT_TOKEN:
        return False
    if not config.AGENT_KEY or not config.CLIENT_ID:
        logger.warning('[enroll] AGENT_KEY or CLIENT_ID missing; cannot enroll. Using legacy auth.')
        return False
    try:
        verify_tls = not (config.SERVER_URL.startswith('http://localhost') or config.SERVER_URL.startswith('http://127.'))
        r = requests.post(
            f'{config.SERVER_URL.rstrip("/")}/api/agents/enroll',
            json={'clientId': config.CLIENT_ID, 'legacyKey': config.AGENT_KEY},
            timeout=10,
            verify=verify_tls,
        )
    except Exception as e:
        logger.warning('[enroll] network error: %s; falling back to legacy AGENT_KEY', e)
        return False
    if r.status_code != 200:
        logger.warning('[enroll] server rejected enrollment: HTTP %d; falling back to legacy AGENT_KEY', r.status_code)
        return False
    token = r.json().get('token')
    if not token:
        return False
    # Persist to the exact .env config.py loaded — NOT next to the executable.
    # On a frozen macOS .app / packaged Windows install those diverge, so writing
    # next to the exe orphaned the token and re-enrolled on every restart.
    env_path = pathlib.Path(config.CONFIG_PATH)
    lines = env_path.read_text().splitlines() if env_path.exists() else []
    lines = [ln for ln in lines if not ln.startswith('AGENT_TOKEN=')]
    lines.append(f'AGENT_TOKEN={token}')
    env_path.write_text('\n'.join(lines) + '\n')
    os.environ['AGENT_TOKEN'] = token
    config.AGENT_TOKEN = token  # make it visible to the rest of the agent without a full reload
    logger.info('[enroll] enrolled successfully; AGENT_TOKEN saved to .env')
    return True


@sio.event
def connect():
    logger.info('Connected to Greyline server')
    _connected.set()


@sio.event
def disconnect():
    logger.warning('Disconnected from server. Reconnecting...')
    _connected.clear()


@sio.on('config_update')
def on_config_update(data):
    logger.info('config_update received: type=%s keys=%s', type(data).__name__,
                list(data.keys()) if isinstance(data, dict) else None)
    if not isinstance(data, dict):
        logger.warning('config_update: ignoring non-dict payload')
        return
    # Isolate the two branches: a failure applying thresholds must not prevent
    # the serverProfile branch from running (that coupling would silently leave
    # isServer=False and the server-health loop inert).
    try:
        thresholds = data.get('thresholds', {})
        if thresholds:
            security_monitor.update_thresholds(thresholds)
            distress.update_thresholds(thresholds)
    except Exception:
        logger.exception('config_update: applying thresholds raised')
    try:
        if 'serverProfile' in data:
            # None/null explicitly clears server mode
            server_health_monitor.update_profile(data.get('serverProfile') or {'isServer': False})
        else:
            logger.info('config_update: no serverProfile key in payload')
    except Exception:
        logger.exception('config_update: applying serverProfile raised')
    try:
        if 'backupProfile' in data:
            backup_agent.configure(data.get('backupProfile'), data.get('backupCredentials'))
        elif 'backupCredentials' in data:
            backup_agent.set_credentials(data.get('backupCredentials'))
    except Exception:
        logger.exception('config_update: applying backupProfile raised')
    try:
        # C1: verify + pin the PSR-signed backup repo descriptor against the baked key.
        # A forged/stale one is ignored (backup_pin keeps the existing pin).
        if 'backupRepoDescriptor' in data:
            import backup_pin
            backup_pin.verify_and_pin(data.get('backupRepoDescriptor'),
                                      config.BAKED_PSR_PUBKEY, config.BACKUP_PIN_PATH,
                                      expected_client_id=config.CLIENT_ID)
    except Exception:
        logger.exception('config_update: applying backupRepoDescriptor raised')
    try:
        if 'ransomwareProfile' in data:
            ransomware_monitor.update_profile(data.get('ransomwareProfile'))
    except Exception:
        logger.exception('config_update: applying ransomwareProfile raised')
    try:
        if 'autoIRProfile' in data:
            containment.update_profile(data.get('autoIRProfile'))
            logger.info('config_update: autoIRProfile applied (enabled=%s)', containment.enabled())
    except Exception:
        logger.exception('config_update: applying autoIRProfile raised')
    try:
        if 'provenanceKeys' in data:
            config.PROVENANCE_KEYS = data.get('provenanceKeys') or []
    except Exception:
        logger.exception('config_update: applying provenanceKeys raised')
    try:
        if 'operatorKeys' in data:
            config.OPERATOR_KEYS = data.get('operatorKeys') or []
    except Exception:
        logger.exception('config_update: applying operatorKeys raised')
    try:
        if 'chatbotKeys' in data:
            config.CHATBOT_KEYS = data.get('chatbotKeys') or []
    except Exception:
        logger.exception('config_update: applying chatbotKeys raised')
    try:
        if 'operatorEnforce' in data:
            config.OPERATOR_ENFORCE = bool(data.get('operatorEnforce'))
    except Exception:
        logger.exception('config_update: applying operatorEnforce raised')
    try:
        if 'scanProfile' in data:
            config.scan_profile = data.get('scanProfile') or config.scan_profile
    except Exception:
        logger.exception('config_update: applying scanProfile raised')


# Long-running actions (app updates) run off the socket thread so they don't
# block heartbeats or other actions; the result is emitted when they finish.
ASYNC_ACTION_TYPES = {'update_app', 'update_all'}


def _dispatch_and_emit(data):
    action_id = data.get('actionId')
    action_type = data.get('type')
    try:
        result = action_handler.execute(data)
    except Exception as e:  # never let an action vanish without a result
        logger.exception('Action handler raised: %s (id=%s)', action_type, action_id)
        result = {'status': 'error', 'stdout': '', 'stderr': f'agent_exception: {e}', 'exitCode': 1}
    result['actionId'] = action_id
    result['type'] = action_type
    try:
        sio.emit('action_result', result)
    except Exception:
        logger.exception('Failed to emit action_result for %s (id=%s)', action_type, action_id)


@sio.on('remote_action')
def on_remote_action(data):
    import time
    import action_provenance_gate as _gate_mod
    action_id = data.get('actionId')
    allow, reason = _gate_mod.gate(
        data,
        config.PROVENANCE_KEYS,
        config.OPERATOR_KEYS,
        this_client=config.CLIENT_ID,
        now_ms=int(time.time() * 1000),
        enforce=config.PROVENANCE_ENFORCE,
        require_signed=config.OPERATOR_ENFORCE,
        chatbot_keys=config.CHATBOT_KEYS,
        baked_psr_keys=config.BAKED_PSR_KEYS,
    )
    if not allow:
        logger.warning(
            'Rejected remote action %s (id=%s): %s', data.get('type'), action_id, reason
        )
        try:
            sio.emit('action_result', {
                'actionId': action_id,
                'type': data.get('type'),
                'status': 'rejected',
                'stdout': '',
                'stderr': reason,
                'exitCode': 126,
            })
        except Exception:
            logger.exception('Failed to emit rejection for %s (id=%s)', data.get('type'), action_id)
        return
    logger.info('Executing remote action: %s (id=%s)', data.get('type'), action_id)
    if data.get('type') in ASYNC_ACTION_TYPES:
        threading.Thread(target=_dispatch_and_emit, args=(data,), daemon=True).start()
        return
    _dispatch_and_emit(data)


@sio.on('scan_now')
def on_scan_now(data):
    """On-demand immediate scan, dispatched off the socket thread like
    remote_action so it can't block heartbeats. Never raises into the sio
    event loop -- any failure (missing target, out-of-scope, engine
    exception) is logged, not propagated."""
    def _run():
        try:
            import scan_agent
        except Exception:
            logger.exception('scan feature unavailable (scan deps not importable); skipping scan_now')
            return
        try:
            # Belt-and-suspenders: `enabled` is the master switch (spec §3.5)
            # and gates ALL scanning, including on-demand. The server already
            # rejects a disabled profile's scan-now dispatch (409), but a
            # stale/racing in-memory profile on this agent must not scan
            # either.
            if not (config.scan_profile or {}).get('enabled'):
                logger.info('scan_now: ignoring dispatch -- scanning is disabled (master switch off)')
                return
            target = (data or {}).get('target')
            if not target:
                return
            result = scan_agent.run_scoped_scan(target, config.scan_profile, config.CLIENT_ID, config.CLIENT_NAME)
            if result.get('status') == 'ok':
                for chunk in scan_agent.build_scan_result(result['payload']):
                    sio.emit('scan_result', chunk)
            else:
                logger.warning('scan_now: %s', result.get('detail'))
                # Surface the refusal/failure to the operator (spec §5: "last
                # scan failed: <reason>") instead of only logging it locally.
                try:
                    sio.emit('scan_result', {
                        'status': 'error',
                        'detail': result.get('detail'),
                        'target': result.get('target', target),
                    })
                except Exception:
                    logger.exception('scan_now: error scan_result emit raised')
        except Exception:
            logger.exception('scan_now handler raised')
    threading.Thread(target=_run, daemon=True, name='scan-now').start()


def _build_url():
    params_dict = {
        'type': 'agent',
        'clientId': config.CLIENT_ID,
        'clientName': config.CLIENT_NAME,
    }
    params = urllib.parse.urlencode(params_dict)
    return f'{config.SERVER_URL}?{params}'


def connect_loop():
    """Keep trying to connect to the server indefinitely."""
    url = _build_url()
    while True:
        try:
            kwargs = {'transports': ['websocket'], 'wait_timeout': 10}
            if config.AGENT_TOKEN:
                kwargs['auth'] = {'token': config.AGENT_TOKEN}
            sio.connect(url, **kwargs)
            sio.wait()
        except Exception as e:
            logger.error('Connection failed: %s — retrying in 10s', e)
            _connected.clear()
            time.sleep(10)


def health_loop():
    """Collect and send health metrics every HEALTH_INTERVAL seconds."""
    health_monitor.prime()  # seed non-blocking cpu_percent so first sample is real
    while True:
        _connected.wait()
        try:
            data = health_monitor.collect()
            sio.emit('health_report', data)
            logger.debug('Health: CPU=%.1f%% RAM=%.1f%% Disk=%.1f%%',
                         data['cpu'], data['ram'], data['disk'])
        except Exception as e:
            logger.error('Health collection error: %s', e)
        time.sleep(config.HEALTH_INTERVAL)


def security_loop():
    """Run security scan every SECURITY_INTERVAL seconds."""
    # Stagger the first scan so health data arrives first
    time.sleep(5)
    while True:
        _connected.wait()
        try:
            sec_alerts = security_monitor.scan()
            for alert in sec_alerts:
                sio.emit('threat_alert', alert)
                logger.info('[%s] %s — %s', alert['severity'], alert['type'], alert['detail'])
            distress_alerts = distress.scan(time.time())
            for alert in distress_alerts:
                sio.emit('threat_alert', alert)
                logger.info('[%s] %s — %s', alert['severity'], alert['type'], alert['detail'])
            if not sec_alerts and not distress_alerts:
                logger.debug('Security scan clean')
        except Exception as e:
            logger.error('Security scan error: %s', e)
        time.sleep(config.SECURITY_INTERVAL)


def server_health_loop():
    """Scan server health every SERVER_HEALTH_INTERVAL seconds.
    Inert (cheap no-op scan) until a serverProfile with isServer=true arrives."""
    time.sleep(8)  # stagger behind health (0s) and security (5s)
    while True:
        _connected.wait()
        try:
            for sig in server_health_monitor.scan():
                sio.emit('threat_alert', sig)
                logger.info('[server-health] [%s] %s (%s)',
                            sig['severity'], sig['title'], sig['status'])
        except Exception as e:
            logger.error('Server-health scan error: %s', e)
        time.sleep(config.SERVER_HEALTH_INTERVAL)


def backup_loop():
    """Run a scheduled backup when one is due; emit the result.

    Cadence is measured from the last SUCCESSFUL backup (persisted), not from
    process start — otherwise every agent restart forces a fresh backup. Only
    a success stamps the clock, so a failed run is retried on the next tick
    rather than being treated as done.
    """
    time.sleep(10)  # stagger behind health (0s), security (5s), and server-health (8s)
    while True:
        _connected.wait()
        nap = config.BACKUP_INTERVAL
        try:
            prof = backup_agent.get_profile()
            if prof and prof.get('enabled'):
                wait = backup_agent.seconds_until_due(
                    time.time(), backup_agent.load_last_backup_success(),
                    config.BACKUP_INTERVAL)
                if wait > 0:
                    # Not due — a restart landed mid-interval. Wait out the
                    # remainder instead of a full interval, so a restart can't
                    # push the next backup a whole cycle into the future.
                    logger.debug('backup not due for %.0fs', wait)
                    nap = min(wait, config.BACKUP_INTERVAL)
                else:
                    res = backup_agent.run_backup()
                    sio.emit('backup_result', res)
                    logger.info('backup_result: %s', res.get('status'))
                    # Only a success stamps the clock: a failure must retry on
                    # the next tick, not be recorded as a recovery point.
                    if res.get('status') == 'ok':
                        backup_agent.record_backup_success(time.time())
        except Exception as e:
            logger.error('Backup loop error: %s', e)
        time.sleep(max(60, nap))


def ransomware_loop():
    """Scan for ransomware every RANSOMWARE_INTERVAL seconds. Default-ON; inert
    only when explicitly disabled or kill-switched."""
    time.sleep(12)  # stagger behind health(0)/security(5)/server-health(8)/backup(10)
    while True:
        _connected.wait()
        try:
            sigs = ransomware_monitor.scan()
            try:
                contained = containment.reflex_contain(sigs)
            except Exception as e:
                contained = None
                logger.error('Containment reflex error: %s', e)
            for sig in sigs:
                if contained and sig.get('kind') == 'ransomware_canary' and sig.get('status', 'firing') == 'firing':
                    sio.emit('threat_alert', {**sig, 'contained': bool(contained.get('isolated')), 'containment': contained})
                else:
                    sio.emit('threat_alert', sig)
                logger.info('[ransomware] [%s] %s (%s)', sig['severity'], sig['title'], sig['status'])
        except Exception as e:
            logger.error('Ransomware scan error: %s', e)
        time.sleep(config.RANSOMWARE_INTERVAL)


def _scan_cycle():
    """One iteration of scan_loop's body, factored out so it's testable
    without an infinite loop.

    Dormant gate: if scan_profile is not enabled, do nothing -- this is the
    load-bearing safety property for a freshly-deployed agent (config.scan_profile
    defaults to enabled=False). If enabled but no approvedRanges have been
    delivered yet, announce discovered subnets once (scan_discovery) so the
    server can offer them for approval, without scanning anything. Once
    enabled + scoped + cadence != 'off', run a scoped scan against each
    approved range and emit the (gzip+base64-chunked) result.
    """
    global _scan_discovery_emitted
    profile = config.scan_profile or {}
    if not profile.get('enabled'):
        return

    try:
        import scan_agent
    except Exception:
        logger.exception('scan feature unavailable (scan deps not importable); skipping scan cycle')
        return

    approved_ranges = profile.get('approvedRanges') or []
    if approved_ranges:
        # Scope is non-empty: clear the once-guard. If scope is later cleared
        # again (network change, or an operator revoking approval), discovery
        # must re-announce rather than staying silent forever behind a guard
        # that only ever latched true once for the whole connected session.
        _scan_discovery_emitted = False
    else:
        if not _scan_discovery_emitted:
            try:
                sio.emit('scan_discovery', {
                    'clientId': config.CLIENT_ID,
                    'subnets': scan_agent.discover_subnets(),
                })
                _scan_discovery_emitted = True
            except Exception:
                logger.exception('scan_cycle: scan_discovery emit raised')
        return

    schedule = profile.get('schedule') or {}
    global _last_scheduled_scan_at
    now = time.time()
    if not _scheduled_scan_due(schedule, now, _last_scheduled_scan_at, config.SCAN_INTERVAL):
        return
    _last_scheduled_scan_at = now  # mark before scanning so a long scan can't double-fire

    for rng in approved_ranges:
        try:
            result = scan_agent.run_scoped_scan(rng, profile, config.CLIENT_ID, config.CLIENT_NAME)
            if result.get('status') == 'ok':
                for chunk in scan_agent.build_scan_result(result['payload']):
                    sio.emit('scan_result', chunk)
                logger.info('scan_result: %s ok', rng)
            else:
                logger.warning('scan_cycle: scan failed for %s: %s', rng, result.get('detail'))
                # Surface the failure to the operator (spec §5: "last scan
                # failed: <reason>") instead of only logging it locally.
                try:
                    sio.emit('scan_result', {
                        'status': 'error',
                        'detail': result.get('detail'),
                        'target': result.get('target', rng),
                    })
                except Exception:
                    logger.exception('scan_cycle: error scan_result emit raised')
        except Exception:
            logger.exception('scan cycle: range %s failed', rng)
            continue


def scan_loop():
    """Run agent-hosted vulnerability scans every SCAN_INTERVAL seconds, gated
    on a server-delivered scan_profile. Dormant (does nothing) until
    scan_profile.enabled is True -- the disabled default means a
    freshly-deployed agent scans nothing."""
    time.sleep(14)  # stagger behind health(0)/security(5)/server-health(8)/backup(10)/ransomware(12)
    while True:
        _connected.wait()
        try:
            _scan_cycle()
        except Exception as e:
            logger.error('Scan loop error: %s', e)
        time.sleep(config.SCAN_INTERVAL)


def _self_register():
    """Register this agent for auto-start on login (Windows or macOS)."""
    if sys.platform == 'win32':
        _self_register_windows()
    elif sys.platform == 'darwin':
        _self_register_macos()


def _self_register_windows():
    """Service-based auto-start. Converges the exe to C:\\Program Files\\Greyline\\,
    replaces any stale GreylineAgent service, and registers it to run as
    LocalSystem with auto-restart. Requires admin once (the interactive flow
    relaunches elevated before calling this); subsequent boots are unattended.
    On a non-elevated launch the copy/registration raises — logged as a warning,
    agent continues in the foreground; operator re-runs as admin.
    """
    import shutil
    import subprocess
    from windows_install import converge_and_install_service
    try:
        converge_and_install_service(
            exe_src=sys.executable,
            run=lambda args: subprocess.run(args, capture_output=True),
            copy=shutil.copy2,
            makedirs=os.makedirs,
        )
    except OSError as e:
        logger.warning(
            "Windows service registration skipped (likely non-elevated launch — "
            "re-run as admin to install the service): %s", e
        )


def _self_register_macos():
    """Install a launchd plist so the agent starts on login."""
    try:
        label = 'com.greyline.agent'
        plist_dir = os.path.expanduser('~/Library/LaunchAgents')
        plist_path = os.path.join(plist_dir, f'{label}.plist')

        if os.path.exists(plist_path):
            logger.debug('LaunchAgent: already registered')
            return

        exe_path = sys.executable
        os.makedirs(plist_dir, exist_ok=True)

        plist_content = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{label}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{exe_path}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/tmp/greyline-agent.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/greyline-agent.log</string>
    <key>ThrottleInterval</key>
    <integer>60</integer>
</dict>
</plist>
"""
        with open(plist_path, 'w') as f:
            f.write(plist_content)

        subprocess.run(['launchctl', 'load', plist_path],
                       capture_output=True, text=True)
        logger.info('Registered for auto-start on login via launchd')
    except Exception as e:
        logger.warning('Auto-start registration skipped: %s', e)


def run_agent_loop(stop_flag=None):
    """Service-friendly entrypoint. Same behaviour as main() but checks
    stop_flag (threading.Event) so the Windows service can request a
    graceful shutdown.
    """
    if stop_flag is None:
        main()
        return
    # Run main() in a daemon thread; poll stop_flag. self_register=False: we're
    # already the installed service, so re-running the installer would stop us.
    import threading as _t
    import functools
    t = _t.Thread(target=functools.partial(main, self_register=False), daemon=True)
    t.start()
    while not stop_flag.is_set():
        stop_flag.wait(timeout=2)
    # SvcStop will WaitForSingleObject — process will be terminated by SCM


def _is_admin_windows() -> bool:
    try:
        import ctypes
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def _relaunch_elevated_windows(params=None) -> bool:
    """Relaunch this exe with a UAC elevation prompt, optionally forwarding
    command-line params (e.g. "--uninstall"). Returns True if a relaunch was
    triggered (caller should exit); False if already elevated."""
    if _is_admin_windows():
        return False
    import ctypes
    ctypes.windll.shell32.ShellExecuteW(None, "runas", sys.executable, params, None, 1)
    return True


def main(self_register=True):
    _pf = _sudoers_install()
    logger.info('sudoers preflight: %s', _pf.reason)

    config.validate()

    logger.info('Greyline agent starting')
    logger.info('  ID:     %s', config.CLIENT_ID)
    logger.info('  Name:   %s', config.CLIENT_NAME)
    logger.info('  Server: %s', config.SERVER_URL)

    # When already running as the installed Windows service (real service OR the
    # `debug` verb), skip self-registration: converge_and_install_service() runs
    # `sc stop GreylineAgent` on the very service we're executing inside, which
    # fires SvcStop, makes SvcDoRun return, and exits the process (exit 0) before
    # it ever connects. Self-registration only belongs to the interactive install.
    if self_register:
        _self_register()

    enroll_if_needed()

    backup_agent.set_result_sink(lambda res: sio.emit('backup_result', res))

    threads = [
        threading.Thread(target=health_loop, daemon=True, name='health'),
        threading.Thread(target=security_loop, daemon=True, name='security'),
        threading.Thread(target=server_health_loop, daemon=True, name='server-health'),
        threading.Thread(target=backup_loop, daemon=True, name='backup'),
        threading.Thread(target=ransomware_loop, daemon=True, name='ransomware'),
        threading.Thread(target=scan_loop, daemon=True, name='scan'),
    ]
    for t in threads:
        t.start()

    connect_loop()


if __name__ == '__main__':
    if sys.platform == "win32" and len(sys.argv) > 1:
        if sys.argv[1] == "--uninstall":
            # Self-contained clean removal for customers who hold only the exe.
            if _relaunch_elevated_windows("--uninstall"):
                sys.exit(0)  # elevated instance will perform the uninstall
            import shutil
            import subprocess
            from windows_install import uninstall
            uninstall(
                run=lambda args: subprocess.run(args, capture_output=True),
                rmtree=shutil.rmtree,
                isdir=os.path.isdir,
            )
            print("Greyline Agent uninstalled.")
            sys.exit(0)
        # Any other argv-given verb on Windows is a service-control verb; let
        # pywin32's HandleCommandLine parse it (install/remove/start/stop/
        # debug/update/restart/--startup etc.).
        if sys.argv[1] == "--install-service":
            sys.argv = [sys.argv[0], "install"]
        from windows_service import main as _wm
        _wm()
    elif sys.platform == "win32" and getattr(sys, 'frozen', False):
        # No args + frozen exe on Windows. Either the SCM started us (run as the
        # service, headless) or someone double-clicked it (interactive).
        from windows_service import run_as_service
        if run_as_service():
            pass  # ran as the service; nothing else to do
        else:
            # Interactive double-click.
            from windows_install import plan_interactive_action
            action = plan_interactive_action(exe_src=sys.executable, onboarded=config.ONBOARDED)
            if action == "already_installed":
                # Running the in-place installed exe again — nothing to do.
                from onboarding_gui import show_already_installed
                show_already_installed()
                sys.exit(0)
            if action == "upgrade":
                # A freshly downloaded build on an already-enrolled device: reinstall
                # it over the running service so the new code actually takes effect
                # (previously this dead-ended and the old agent kept running).
                if _relaunch_elevated_windows():
                    sys.exit(0)  # elevated instance will perform the upgrade
                _self_register_windows()  # stop+delete old service, copy new exe, restart
                from onboarding_gui import show_upgraded
                show_upgraded()
                sys.exit(0)
            # Not onboarded → need admin to install the service afterwards.
            if _relaunch_elevated_windows():
                sys.exit(0)  # elevated instance will take over
            from onboarding_gui import run_setup
            if not run_setup():
                sys.exit(0)  # user cancelled or onboarding incomplete
            # Onboarded successfully → install + start the background service.
            _self_register_windows()
            sys.exit(0)
    else:
        try:
            main()
        except Exception as e:
            logging.getLogger(__name__).exception('Fatal error: %s', e)
            input('Press Enter to exit...')
            sys.exit(1)
