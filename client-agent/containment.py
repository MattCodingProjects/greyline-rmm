# client-agent/containment.py
"""Ransomware containment actions (SP-B). Windows-first.

isolate_host  — host-firewall lockdown that keeps ONLY the Greyline management
                channel (and DNS) reachable, so the box stays controllable.
                IMPORTANT: the moment the default-deny policy is applied the
                agent's live Socket.IO connection is dropped. The dispatcher
                MUST use wait:true so it receives the action result
                synchronously over HTTP before the socket dies.
release_host  — undo isolation, restoring the prior firewall policy.
kill_encryptor — force-kill suspected ransomware process(es).

State for a precise release is persisted to _STATE_PATH (next to the agent's
other state). Firewall changes need admin; the Windows agent runs as the
LocalSystem service, which has it.
"""
import json
import os
import platform
import re
import socket
import sys
import time

# Process names safe to pass to taskkill/killall. Anchored + no wildcards, so a
# 'lsass*' value can't slip past the exact-name critical denylist via taskkill /IM
# wildcard matching.
_SAFE_KILL_NAME = re.compile(r'^[A-Za-z0-9._-]{1,64}$')

_IS_WINDOWS = platform.system().lower().startswith('win')
_STATE_PATH = os.path.join(
    os.environ.get('PROGRAMDATA', os.path.expanduser('~')), 'Greyline', '.autoir-state.json')
_RULE_PREFIX = 'Greyline-AutoIR-Allow'


def _run(argv, timeout=55, env=None):
    # Re-bound to action_handler._run in tests / at call time; this default keeps
    # the module importable standalone.
    from action_handler import _run as real_run
    return real_run(argv, timeout=timeout, env=env)


def _ok(stdout='', stderr='', exit_code=0):
    from action_handler import _ok as real_ok
    return real_ok(stdout, stderr, exit_code)


def _err(msg):
    from action_handler import _err as real_err
    return real_err(msg)


def _monitor_host():
    url = os.environ.get('SERVER_URL', '')
    # strip scheme + path → host[:port]
    host = url.split('://', 1)[-1].split('/', 1)[0].split(':', 1)[0]
    return host or 'monitor.example.com'


def _resolve_ips(host):
    try:
        return sorted({info[4][0] for info in socket.getaddrinfo(host, None)})
    except OSError:
        return []


def _save_state(state):
    os.makedirs(os.path.dirname(_STATE_PATH), exist_ok=True)
    with open(_STATE_PATH, 'w') as fh:
        json.dump(state, fh)


def _load_state():
    try:
        with open(_STATE_PATH) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {}


def is_isolated() -> bool:
    """True iff active auto-IR firewall isolation is recorded in state.

    This is the gate the in-place restore action checks: a destructive
    overwrite is permitted ONLY on an already-contained host.
    """
    return bool(_load_state().get('isolated'))


def _default_allow_hosts() -> list[str]:
    """Allowlist for reflex isolation: the management channel, plus the R2
    backup endpoint when restic credentials are present (so a restore can pull
    a snapshot through the isolated host). R2 host is best-effort — omitted if
    creds are absent; never strands the box."""
    hosts = [_monitor_host()]
    try:
        import backup_agent
        rh = backup_agent.r2_host()
        if rh and rh not in hosts:
            hosts.append(rh)
    except Exception:
        pass
    return hosts


def release_host(payload):
    if not _IS_WINDOWS:
        return _err('release_host is Windows-only in this release')
    state = _load_state()
    outputs = [_run(['netsh', 'advfirewall', 'set', 'allprofiles',
                     'firewallpolicy', 'allowinbound,allowoutbound'])]
    for name in state.get('rules', []):
        outputs.append(_run(['netsh', 'advfirewall', 'firewall', 'delete', 'rule', f'name={name}']))
    bad = [o for o in outputs if o['exitCode'] != 0]
    if bad:
        return _err('release_host: ' + '; '.join(o['stderr'] for o in bad))
    _save_state({'isolated': False, 'rules': []})
    return _ok('isolation released; normal connectivity restored')


def isolate_host(payload):
    if not _IS_WINDOWS:
        return _err('isolate_host is Windows-only in this release')
    # ALWAYS retain the management channel (+ the R2 restore endpoint from the
    # default). A caller-supplied allowHosts may ADD hosts but must never be able to
    # drop the monitor host — severing it would make the box unrecoverable remotely
    # (release_host could never arrive) while allowlisting an attacker-chosen host
    # for covert egress. Merge with the monitor host first; dedup preserving order.
    supplied = payload.get('allowHosts')
    supplied = [h for h in supplied if isinstance(h, str) and h] if isinstance(supplied, list) else []
    hosts = list(dict.fromkeys([*_default_allow_hosts(), *supplied]))
    ips = []
    for h in hosts:
        ips.extend(_resolve_ips(h))
    ips = sorted(set(ips))
    if not ips:
        return _err('isolate_host: no management IPs resolved — aborting to avoid stranding the host')
    # 1. default-deny inbound + outbound across all profiles
    deny = _run(['netsh', 'advfirewall', 'set', 'allprofiles',
                 'firewallpolicy', 'blockinbound,blockoutbound'])
    if deny['exitCode'] != 0:
        return _err('isolate_host: failed to set default-deny firewall policy: ' + deny['stderr'])
    outputs = [deny]
    # The rule names this call will own.
    dns_rule = f'{_RULE_PREFIX}-DNS'
    rule_names = [dns_rule, *[f'{_RULE_PREFIX}-{ip}' for ip in ips]]
    # Pre-clean, because `netsh advfirewall firewall add rule` APPENDS: Windows
    # permits many rules sharing one name, so a repeat isolation silently stacks
    # duplicates (observed live 2026-07-29 — three cycles left three identical
    # pairs). Worse, a rule from a prior isolation whose management IP has since
    # changed carries a name `release_host` will never delete — it only removes
    # what state recorded — leaving an orphaned hole in the deny policy. So clear
    # both: whatever the last isolation recorded, and every name we are about to
    # add. A delete that matches nothing exits non-zero; that is the normal
    # first-run case, so these results are deliberately NOT collected into
    # `outputs` and cannot fail the isolation.
    stale_rules = _load_state().get('rules') or []
    for name in dict.fromkeys([*stale_rules, *rule_names]):
        _run(['netsh', 'advfirewall', 'firewall', 'delete', 'rule', f'name={name}'])
    # 2. allow DNS so we can keep resolving the management host
    outputs.append(_run(['netsh', 'advfirewall', 'firewall', 'add', 'rule',
                         f'name={dns_rule}', 'dir=out', 'action=allow',
                         'protocol=UDP', 'remoteport=53']))
    # 3. allow outbound 443 to each management IP
    for ip in ips:
        outputs.append(_run(['netsh', 'advfirewall', 'firewall', 'add', 'rule',
                             f'name={_RULE_PREFIX}-{ip}', 'dir=out', 'action=allow',
                             'protocol=TCP', 'remoteport=443', f'remoteip={ip}']))
    # Confirm the allow rules applied BEFORE recording isolation. If any failed,
    # the host may be default-deny WITHOUT a working management path — roll back to
    # avoid stranding it off-network (unrecoverable remotely), and do NOT mark it
    # isolated. is_isolated() gates the destructive in-place restore, so it must
    # reflect reality, not the attempt.
    bad = [o for o in outputs if o['exitCode'] != 0]
    if bad:
        _run(['netsh', 'advfirewall', 'set', 'allprofiles',
              'firewallpolicy', 'allowinbound,allowoutbound'])
        for name in rule_names:
            _run(['netsh', 'advfirewall', 'firewall', 'delete', 'rule', f'name={name}'])
        _save_state({'isolated': False, 'rules': []})
        return _err('isolate_host: firewall rule setup failed, rolled back to avoid '
                    'stranding the host: ' + '; '.join(o['stderr'] for o in bad))
    _save_state({'isolated': True, 'rules': rule_names, 'allowHosts': hosts, 'ips': ips})
    return _ok(f'isolated; management allowlisted: {", ".join(ips) or "(none resolved)"}')


_profile: dict = {'enabled': False, 'killEncryptor': True}


def reset_state() -> None:
    """Reset profile to defaults (disabled). Intended for tests."""
    _profile.clear()
    _profile.update({'enabled': False, 'killEncryptor': True})
    _reflex_latched['active'] = False


def update_profile(profile) -> None:
    """Apply autoIRProfile from config_update. Non-dict clears to defaults."""
    if not isinstance(profile, dict):
        reset_state()
        return
    _profile['enabled'] = bool(profile.get('enabled', False))
    _profile['killEncryptor'] = bool(profile.get('killEncryptor', True))


def enabled() -> bool:
    """Return True only if autoIR is explicitly enabled by the server profile."""
    return bool(_profile.get('enabled', False))


def kill_enabled() -> bool:
    """Return True if the killEncryptor action is permitted (default True)."""
    return bool(_profile.get('killEncryptor', True))


_reflex_latched: dict = {'active': False}


def _has_firing_canary(signals):
    return any(s.get('kind') == 'ransomware_canary' and s.get('severity') == 'CRITICAL'
               and s.get('status', 'firing') == 'firing' for s in signals)


def _has_canary_resolve(signals):
    return any(s.get('kind') == 'ransomware_canary' and s.get('status') == 'resolved' for s in signals)


def reflex_contain(signals):
    """Auto-contain on a firing ransomware_canary CRITICAL signal.

    Fires at most once per incident (latch cleared on resolve).
    Returns {'isolated': bool, 'killed': bool} or None (no action).
    """
    if _has_canary_resolve(signals):
        _reflex_latched['active'] = False
    if not enabled() or not _has_firing_canary(signals) or _reflex_latched['active']:
        return None
    _reflex_latched['active'] = True
    iso = isolate_host({})
    killed = False
    if kill_enabled():
        kr = kill_encryptor({})
        # Must mean "a process actually died", NOT "the call didn't error".
        # The write-rate heuristic finding no target returns a non-error result,
        # which previously reported killed:true while the encryptor was still
        # running (measured live at 2 MB/s). Absent field => fail safe to False.
        killed = bool(kr.get('killedTargets'))
    return {'isolated': iso.get('status') != 'error', 'killed': killed}


# OS-critical processes + the Greyline agent itself — never killed by the heuristic.
_OS_CRITICAL_SAFELIST = {
    # Windows
    'system', 'system idle process', 'services.exe', 'svchost.exe',
    'lsass.exe', 'wininit.exe', 'csrss.exe', 'smss.exe',
    'greylineagent.exe',
    # macOS — killing any of these logs the user out or panics the box
    'launchd', 'kernel_task', 'windowserver', 'loginwindow', 'coreaudiod',
    'securityd', 'mds', 'mds_stores', 'configd', 'distnoted',
    # Linux
    'systemd', 'init',
    # the agent itself (posix)
    'greylineagent',
}
# The python interpreter is safelisted ONLY in dev, where the agent runs unfrozen
# as python. In a frozen/prod build the agent is greylineagent(.exe), so a
# python-based encryptor must remain killable — don't shield the interpreter.
_DEV_INTERPRETER_SAFELIST = {'python.exe', 'pythonw.exe', 'python3', 'python'}


def _is_frozen() -> bool:
    """True in a PyInstaller-frozen build (prod agent), False in dev/tests."""
    return bool(getattr(sys, 'frozen', False))


def _kill_safelist() -> set:
    sl = set(_OS_CRITICAL_SAFELIST)
    if not _is_frozen():
        sl |= _DEV_INTERPRETER_SAFELIST
    return sl


def is_critical_process(name) -> bool:
    """True if `name` is an OS-critical process or the agent itself. Must be honored
    by EVERY explicit kill path (kill_process, kill_encryptor) — not just the
    ransomware heuristic — so a forged/mistaken action can't `taskkill /IM lsass.exe`
    and crash the box. Frozen-aware (the dev python interpreter is shielded in dev)."""
    return isinstance(name, str) and name.strip().lower() in _kill_safelist()
_WRITE_RATE_THRESHOLD = 5_000_000  # bytes/sec sustained
_SAMPLE_SECONDS = 1.5


def _psutil_processes():
    """Return [(pid, name, write_bytes), ...]. Isolated for testing."""
    import psutil
    out = []
    for p in psutil.process_iter(['pid', 'name']):
        try:
            io = p.io_counters()
            out.append((p.info['pid'], p.info['name'] or '', io.write_bytes))
        except (psutil.NoSuchProcess, psutil.AccessDenied, AttributeError):
            continue
    return out


def _kill_pid(pid):
    if _IS_WINDOWS:
        return _run(['taskkill', '/F', '/T', '/PID', str(pid)])
    return _run(['kill', '-9', str(pid)])


def _kill_name(name):
    if _IS_WINDOWS:
        return _run(['taskkill', '/F', '/T', '/IM', name])
    return _run(['killall', '-9', '--', name])


def _heuristic_targets():
    first = {pid: wb for pid, _, wb in _psutil_processes()}
    time.sleep(_SAMPLE_SECONDS)
    rate_per = max(_SAMPLE_SECONDS, 1e-9)
    safelist = _kill_safelist()
    targets = []
    for pid, name, wb in _psutil_processes():
        if name.lower() in safelist:
            continue
        delta = wb - first.get(pid, wb)  # new process (pid absent in first) → delta=0, not flagged (conservative)
        if delta / rate_per >= _WRITE_RATE_THRESHOLD:
            targets.append(pid)
    return targets


def kill_encryptor(payload):
    pids = payload.get('pids')
    names = payload.get('names')
    killed, outputs, refused = [], [], []
    if pids:
        for pid in pids:
            # Best-effort: refuse to kill an OS-critical process even by PID.
            try:
                import psutil
                if is_critical_process(psutil.Process(pid).name()):
                    refused.append(str(pid)); continue
            except Exception:
                pass
            outputs.append(_kill_pid(pid)); killed.append(str(pid))
    if names:
        for name in names:
            # Reject wildcards / unsafe names BEFORE the denylist: taskkill /IM
            # wildcard-matches, so an unvalidated 'lsass*' would hit lsass.exe.
            if not (isinstance(name, str) and _SAFE_KILL_NAME.match(name)):
                refused.append(str(name)); continue
            if is_critical_process(name):
                refused.append(name); continue
            outputs.append(_kill_name(name)); killed.append(name)
    if not pids and not names:
        for pid in _heuristic_targets():
            outputs.append(_kill_pid(pid)); killed.append(str(pid))
    refused_note = f' (refused: {", ".join(refused)})' if refused else ''
    if not killed:
        # `killedTargets: []` is load-bearing, not decoration: reflex_contain
        # reports containment telemetry from it. A no-targets result is still a
        # non-error result, so callers cannot infer "nothing died" from status.
        res = _ok(f'kill_encryptor: no targets killed{refused_note}')
        res['killedTargets'] = []
        return res
    bad = [o for o in outputs if o['exitCode'] != 0]
    status = 'partial' if bad else 'killed'
    res = _ok(f'{status}: {", ".join(killed)}{refused_note}',
              '; '.join(o['stderr'] for o in bad), 0)
    res['killedTargets'] = list(killed)
    return res
