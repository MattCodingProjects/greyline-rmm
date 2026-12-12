"""agent_decommission: disable autostart, ack, then stop this agent.

Dispatched ONLY by the server's decommission flow (never via /api/actions).
Order matters: the returned result must reach the server before the process
dies, so the actual stop is delegated to a DETACHED helper that fires after a
short delay. The server treats a missing ack as 'blocked, not stopped'.

Ships DORMANT: pre-rebuild agents return 'unsupported action' and the server
records the blocked-not-stopped warning.
"""
import os
import platform
import subprocess
import threading

_WINDOWS_SERVICE = 'GreylineAgent'
_MAC_LABEL = 'com.greyline.agent'
_MAC_PLIST = '/Library/LaunchDaemons/com.greyline.agent.plist'
_STOP_DELAY_S = 3
# Fallback exit fires well AFTER the service-manager stop so a clean SCM stop
# (no failure-recovery restart) wins the race on real installs.
_EXIT_FALLBACK_S = 10


def _disable_windows():
    # sc's quirky syntax: 'start=' and the value are separate argv entries.
    r = subprocess.run(['sc', 'config', _WINDOWS_SERVICE, 'start=', 'disabled'],
                       capture_output=True, text=True, timeout=15)
    return r.returncode == 0


def _schedule_stop_windows():
    # Detached so it survives this process; 'sc stop' is a clean SCM stop.
    # ping is the delay mechanism (timeout.exe needs a console stdin and exits
    # instantly when detached/headless): -n 4 ~= 3s (_STOP_DELAY_S).
    flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    subprocess.Popen(
        f'ping -n 4 127.0.0.1 >NUL & sc stop {_WINDOWS_SERVICE}',
        shell=True, creationflags=flags,
    )


def _disable_macos():
    try:
        os.remove(_MAC_PLIST)  # no plist -> no relaunch at boot
        return True
    except FileNotFoundError:
        return True  # already gone — disabled is disabled
    except OSError:
        return False


def _schedule_stop_macos():
    # bootout kills THIS process — run it from a detached session after a
    # delay so the action_result emit gets out first.
    subprocess.Popen(
        ['/bin/sh', '-c', f'sleep {_STOP_DELAY_S}; launchctl bootout system/{_MAC_LABEL}'],
        start_new_session=True,
    )


def _schedule_exit_fallback():
    # Dev / not-installed runs have no service manager to stop us — exit
    # ourselves. On real installs the SCM/launchd stop lands first.
    t = threading.Timer(_EXIT_FALLBACK_S, os._exit, args=(0,))
    t.daemon = True
    t.start()


def agent_decommission(payload):
    system = platform.system()
    if system == 'Windows':
        try:
            disabled = _disable_windows()
        except Exception:
            disabled = False
        try:
            _schedule_stop_windows()
        except Exception:
            pass
    elif system == 'Darwin':
        try:
            disabled = _disable_macos()
        except Exception:
            disabled = False
        try:
            _schedule_stop_macos()
        except Exception:
            pass
    else:
        disabled = False
    _schedule_exit_fallback()
    if disabled:
        detail = f'decommission: autostart disabled; agent stopping in {_STOP_DELAY_S}s'
        return {'status': 'success', 'stdout': detail, 'stderr': '', 'exitCode': 0}
    return {'status': 'error', 'stdout': '',
            'stderr': 'decommission: failed to disable autostart (agent will still stop/exit)',
            'exitCode': 1}
