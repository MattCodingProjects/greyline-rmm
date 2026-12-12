"""
ransomware_monitor.py — Tier-1 canary-based ransomware detection.

Plants hidden decoy files in watched directories, hashes them, and on each
scan() detects tampering or deletion → emits a CRITICAL 'ransomware_canary'
signal.

State machine mirrors server_health_monitor.py exactly:
  _firing dict  ·  _transition()  ·  _signal()  ·  reset_state()
  update_profile()  ·  enabled()  ·  scan()

Default-ON: enabled() is True before any profile is pushed (unlike
server_health_monitor which defaults off).

Kill-switch: set env RANSOMWARE_DETECTION=off|false|0 to disable entirely.
"""

import hashlib
import json
import logging
import os
import pathlib
import re
import subprocess
import time

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

REFIRE_SECONDS: float = 300.0  # re-alert every 5 min while a canary stays bad

# Tier-2 mass-change heuristic: sliding window width in seconds.
_MASS_CHANGE_WINDOW: int = 120

# The Tier-2 mass-change walk os.stat's every file under the watched paths;
# on a normal machine that means walking the whole home tree every 60s. The
# 60s canary check above is the primary detector, so throttle the walk to
# once/5min (env-overridable). _MASS_CHANGE_WINDOW is unchanged, so per-walk
# sensitivity is identical when it runs.
_MASS_CHANGE_SCAN_INTERVAL: int = int(os.getenv('RANSOMWARE_FULLSCAN_INTERVAL', '300'))
_last_mass_change_scan_at: float = 0.0

_CANARIES_PER_DIR: int = 3

# Names chosen to look like ordinary hidden system files on both Mac and Linux.
# The leading characters are intentionally spread to alphabetical extremes:
#   '.gl-0...' sorts very early (after leading dot, '0' < any letter)
#   '.gl-a...' sorts near the start of the letter range
#   '.gl-z...' sorts very late (after leading dot, 'z' is last letter)
# This ensures ransomware that iterates a directory alphabetically hits a
# canary early AND late in the listing, maximising detection coverage.
# Future mass-change heuristic: exclude canaries by checking membership in
# the set of paths in the registry (not by name prefix), so renaming these
# never silently breaks the exclusion.
_CANARY_NAMES: list[str] = [
    '.gl-0-cache',
    '.gl-a-index',
    '.gl-z-sync',
]

# Deterministic canary content — hash is known before planting.
_CANARY_CONTENT: bytes = (
    b'GREYLINE_CANARY_v1\n'
    b'This file is used by Greyline Monitor to detect ransomware activity.\n'
    b'Do not modify or delete this file.\n'
)

def _default_registry_path() -> str:
    """Canary registry location: a writable, persistent path for the running
    account. On Windows the service runs as LocalSystem, so use ProgramData
    (matches the agent's other mutable state); elsewhere use the user's home.
    """
    if os.name == 'nt':
        base = os.environ.get('ProgramData', r'C:\ProgramData')
        return os.path.join(base, 'Greyline', 'canary-registry.json')
    return os.path.join(str(pathlib.Path.home()), '.greyline', 'canary-registry.json')


# Default registry path; tests monkeypatch this attribute.
_REGISTRY_PATH: str = _default_registry_path()

# ---------------------------------------------------------------------------
# Module state
# ---------------------------------------------------------------------------

_profile: dict = {
    'enabled': True,   # default-ON — different from server_health_monitor
    'paths': [],
    'threshold': 50,   # Tier-2: files-modified-per-window that triggers WARNING
}

_firing: dict = {}    # key → timestamp of last fire


# ---------------------------------------------------------------------------
# Kill-switch
# ---------------------------------------------------------------------------

def _kill_switched() -> bool:
    """Return True if the env var disables ransomware detection."""
    val = os.environ.get('RANSOMWARE_DETECTION', '').strip().lower()
    return val in ('off', 'false', '0')


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def enabled() -> bool:
    if _kill_switched():
        return False
    return bool(_profile.get('enabled', True))


def reset_state() -> None:
    """Test helper — clear all module state."""
    _profile.clear()
    _profile['enabled'] = True
    _profile['paths'] = []
    _profile['threshold'] = 50
    _firing.clear()


def update_profile(profile) -> None:
    """Called when the server pushes a ransomwareProfile via config_update.

    Passing None (or a non-dict) resets to default-ON with no watched paths.
    """
    if not isinstance(profile, dict):
        reset_state()
        return
    _profile['enabled'] = bool(profile.get('enabled', True))
    paths = profile.get('paths', [])
    if isinstance(paths, list):
        _profile['paths'] = [p for p in paths if isinstance(p, str) and p.strip()]
    else:
        _profile['paths'] = []
    t = profile.get('threshold', 50)
    if isinstance(t, (int, float)) and t > 0:
        _profile['threshold'] = int(t)
    else:
        if 'threshold' in profile:
            logger.warning('ransomware threshold %r invalid; using 50', t)
        _profile['threshold'] = 50
    logger.info('Ransomware profile updated: %s', _profile)


# ---------------------------------------------------------------------------
# State-machine helpers (mirror server_health_monitor exactly)
# ---------------------------------------------------------------------------

def _transition(key: str, is_bad: bool, now: float):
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


def _signal(severity: str, kind: str, title: str, detail: str,
            service=None, status: str = 'firing') -> dict:
    sig = {
        'severity': severity,
        'type': kind,
        'detail': detail,
        'category': 'ransomware',
        'kind': kind,
        'title': title,
        'status': status,
    }
    if service is not None:
        sig['service'] = service
    return sig


# ---------------------------------------------------------------------------
# Path resolution
# ---------------------------------------------------------------------------

# Profiles under C:\Users that are NOT interactive users (system/service/template).
_PROFILE_DENYLIST = frozenset({
    'default', 'default user', 'public', 'all users',
    'localservice', 'networkservice', 'systemprofile', 'defaultapppool',
    'wdagutilityaccount',  # Defender Application Guard
})

# Sysprep leaves numbered staging profiles (defaultuser0, defaultuser1, ...).
# Anchored so a real user named e.g. 'mydefaultuser0' is still watched.
_SYSPREP_PROFILE_RE = re.compile(r'^defaultuser\d+$')


def _is_denylisted_profile(name: str) -> bool:
    """True when *name* (a bare profile dir name under C:\\Users) is a
    system/service/template profile rather than a real interactive user.

    Planting canaries in these produces canaries no restore ever recovers,
    which then block SP-C's post-restore clean-verify forever (F6).
    """
    lowered = name.lower()
    return lowered in _PROFILE_DENYLIST or bool(_SYSPREP_PROFILE_RE.match(lowered))


def _interactive_user_dirs(users_base=None) -> list[str]:
    """Windows: canary directories (Documents/Desktop) for every real
    interactive user profile under C:\\Users.

    Excludes system/service/template profiles (`_is_denylisted_profile`). Only
    includes Documents/Desktop that already exist — never creates folders,
    never plants in the bare profile root. Returns [] if `users_base` can't be
    listed; never raises (a single bad profile is skipped).
    """
    if users_base is None:
        system_drive = os.environ.get('SystemDrive', 'C:')
        users_base = os.path.join(system_drive + os.sep, 'Users')
    try:
        names = os.listdir(users_base)
    except OSError:
        return []
    dirs: list[str] = []
    for name in names:
        if _is_denylisted_profile(name):
            continue
        profile = os.path.join(users_base, name)
        try:
            if not os.path.isdir(profile):
                continue
            for sub in ('Documents', 'Desktop'):
                candidate = os.path.join(profile, sub)
                if os.path.isdir(candidate):
                    dirs.append(candidate)
        except OSError:
            # PermissionError on Windows junctions/symlinks (e.g. some OneDrive
            # or roaming profiles) — skip that profile, keep enumerating.
            continue
    return dirs


def _default_paths() -> list[str]:
    """Fallback watch paths when the profile provides none.

    Windows: plant in every interactive user profile (so a LocalSystem-run
    service hits real user data, not its own systemprofile). If enumeration
    yields nothing, fall back to this account's own home so we never go blind.
    macOS/Linux: the agent runs as the interactive user, so home is correct.
    """
    if os.name == 'nt':
        dirs = _interactive_user_dirs()
        if dirs:
            return dirs
    home = str(pathlib.Path.home())
    candidates = [
        home,
        os.path.join(home, 'Documents'),
        os.path.join(home, 'Desktop'),
    ]
    return [p for p in candidates if os.path.isdir(p)]


def _watched_paths() -> list[str]:
    paths = _profile.get('paths', [])
    return paths if paths else _default_paths()


# ---------------------------------------------------------------------------
# Title helpers
# ---------------------------------------------------------------------------

def _title_mass_change(device_path: str) -> str:
    return f'Mass file changes detected in {device_path}'


# ---------------------------------------------------------------------------
# Tier-2: mass-change heuristic helpers
# ---------------------------------------------------------------------------

def _count_recent_changes(now: float, canary_paths: set) -> tuple[int, str]:
    """Walk watched dirs and count files modified within _MASS_CHANGE_WINDOW.

    Files whose absolute path is in *canary_paths* are excluded (registry
    membership, not name-prefix matching).  Per-file and per-dir errors are
    caught and skipped — never crashes scan.

    Returns (count, label) where label is the first existing watched dir (for
    use in alert titles), or '' when no dirs exist.
    """
    cutoff = now - _MASS_CHANGE_WINDOW
    # Cap: once count exceeds threshold*2 the burst is confirmed — stop walking
    # early instead of scanning an entire home tree for every device every ~60s.
    burst_cap = _profile['threshold'] * 2
    count = 0
    label = ''
    for directory in _watched_paths():
        if not os.path.isdir(directory):
            continue
        if not label:
            label = directory
        try:
            done = False
            for dirpath, _dirs, files in os.walk(directory):
                for fname in files:
                    fpath = os.path.join(dirpath, fname)
                    if fpath in canary_paths:
                        continue
                    try:
                        mtime = os.stat(fpath).st_mtime
                        if mtime >= cutoff:
                            count += 1
                            if count > burst_cap:
                                done = True
                                break
                    except OSError:
                        pass
                if done:
                    break
        except OSError:
            pass
        if count > burst_cap:
            break
    return count, label


def _title_canary(directory: str) -> str:
    return f'Ransomware canary tampered in {os.path.basename(directory) or directory}'


# ---------------------------------------------------------------------------
# Hashing
# ---------------------------------------------------------------------------

def _hash(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# ---------------------------------------------------------------------------
# Registry persistence
# ---------------------------------------------------------------------------

def _load_registry() -> dict:
    """Load canary registry from disk; return {} on any error."""
    try:
        with open(_REGISTRY_PATH, 'r', encoding='utf-8') as fh:
            data = json.load(fh)
        if isinstance(data, dict):
            return data
    except (OSError, json.JSONDecodeError):
        pass
    return {}


def _save_registry(registry: dict) -> None:
    """Persist registry to disk, creating parent dirs as needed."""
    try:
        os.makedirs(os.path.dirname(_REGISTRY_PATH), exist_ok=True)
        with open(_REGISTRY_PATH, 'w', encoding='utf-8') as fh:
            json.dump(registry, fh, indent=2)
    except OSError as exc:
        logger.warning('ransomware_monitor: could not save registry: %s', exc)


def _norm_path(path: str) -> str:
    """Normalize a path for comparison. `normcase` case-folds and unifies
    separators on Windows and is identity on POSIX, so this is safe to apply
    unconditionally.
    """
    return os.path.normcase(os.path.normpath(path))


def canary_status() -> dict:
    """Read-only canary integrity check used by the SP-C VERIFY step.

    Re-reads every registered canary whose directory the agent CURRENTLY
    watches and compares its hash to the recorded baseline. Unlike scan(), it
    does NOT advance fire/resolve transition state, so it is safe to call
    out-of-band. Returns {'clean': bool, 'bad': [paths], 'ignored': int}.

    Scope matters (F6). The registry persists every canary ever planted, but
    scan() only checks the directories _watched_paths() currently yields. A
    canary outside that set can no longer fire a CRITICAL, so it must not be
    able to veto SP-C lifting isolation either — otherwise a stale profile
    (sysprep leftover, deleted user, offline roaming profile) holds a host
    isolated forever after a fully successful restore. Out-of-scope entries
    are counted in 'ignored' and are NOT pruned: keeping them preserves their
    tamper baseline for if the directory returns.

    Fail-safe (load-bearing): clean=True means EVIDENCE was gathered, not
    merely that nothing failed. Concretely, at least one in-scope canary must
    have been read and its hash must have matched its baseline — tracked by a
    `verified` counter — AND `bad` must be empty. A count of entries
    considered is not enough: an entry can be in scope and never actually get
    compared (empty scope, empty/destroyed registry, every entry out of
    scope, or every in-scope canary unreadable this pass), and none of those
    states may read as clean. SP-C lifts isolation on clean=True; a host we
    never actually verified must never qualify.

    An unreadable canary (OSError, not deletion) is neither tamper nor health:
    it does not go into `bad` (that would false-alarm on a transient lock),
    but it also does not increment `verified` (an unreadable file is not
    evidence the host is clean — the same sharing-violation an in-progress
    encryptor holding exclusive handles produces would otherwise let a still-
    active attack fail open).
    """
    registry = _load_registry()
    scope = {_norm_path(d) for d in _watched_paths() if os.path.isdir(d)}

    bad = []
    verified = 0
    ignored = 0
    for path, expected in registry.items():
        if _norm_path(os.path.dirname(path)) not in scope:
            ignored += 1
            continue
        try:
            with open(path, 'rb') as fh:
                if _hash(fh.read()) != expected:
                    bad.append(path)
                else:
                    verified += 1
        except FileNotFoundError:
            bad.append(path)
        except OSError:
            pass  # unreadable this pass — not tamper, not evidence of health
    return {'clean': verified > 0 and not bad, 'bad': bad, 'ignored': ignored}


# ---------------------------------------------------------------------------
# Canary management
# ---------------------------------------------------------------------------

def _plant_canaries(directory: str, registry: dict) -> bool:
    """Plant canary files in *directory* and record their hashes in *registry*.

    Idempotent — only writes a file if it does not already exist in the
    registry.  Never overwrites a registered canary's recorded hash, so a
    tampered file on disk does not corrupt the expected-hash baseline.
    Returns True if the registry was modified (new entries added).
    """
    registry_changed = False
    for name in _CANARY_NAMES[:_CANARIES_PER_DIR]:
        path = os.path.join(directory, name)
        key = path
        if key in registry:
            # Already registered — honour the stored baseline; do not re-read.
            # If the file was deleted by ransomware, replant it so the canary
            # is available for future scans, but keep the stored hash as the
            # expected value.
            if not os.path.exists(path):
                try:
                    with open(path, 'wb') as fh:
                        fh.write(_CANARY_CONTENT)
                    logger.info('ransomware_monitor: replanted deleted canary %s', path)
                except OSError as exc:
                    logger.warning('ransomware_monitor: could not replant canary %s: %s', path, exc)
            continue
        # New canary — always (over)write the file to the canonical content,
        # then record the canonical hash.  Overwriting is required because a
        # stale/foreign file left by a prior install would otherwise cause the
        # next scan to see a hash mismatch and fire a false CRITICAL forever.
        try:
            with open(path, 'wb') as fh:
                fh.write(_CANARY_CONTENT)
            # Best-effort Windows hide — fails silently on any error so it
            # never prevents planting.
            if os.name == 'nt':
                try:
                    subprocess.run(
                        ['attrib', '+h', path],
                        check=False,
                        capture_output=True,
                    )
                except Exception:  # noqa: BLE001
                    pass
            registry[key] = _hash(_CANARY_CONTENT)
            registry_changed = True
        except OSError as exc:
            logger.warning('ransomware_monitor: could not plant canary %s: %s', path, exc)
    return registry_changed


def _clear_file_attrs(path: str) -> None:
    """Windows: drop hidden/read-only/system so the file can be reopened for
    writing. Planted canaries are marked +h, and `open(path,'wb')` on a hidden
    file fails with WinError 5 — the same trap the attack simulator hit (F1).
    No-op elsewhere; never raises."""
    if os.name != 'nt':
        return
    try:
        subprocess.run(['attrib', '-h', '-r', '-s', path],
                       check=False, capture_output=True)
    except Exception:  # noqa: BLE001
        pass


def rebaseline_canaries() -> dict:
    """Operator-invoked recovery: rewrite every IN-SCOPE registered canary back
    to the canonical content and re-record its baseline.

    Why this is not automatic (load-bearing, F10). A canary encrypted *in
    place* — same filename — is never replanted by `_plant_canaries`, which
    only replants a MISSING file, and `restic restore` without `--delete`
    won't overwrite it unless it was in the snapshot. So the host is stuck
    with a permanently firing CRITICAL and a permanent `clean:false`, with no
    way back to a good baseline.

    The obvious fix — re-baselining as part of the restore — is actively
    harmful: `canary_status()` runs immediately after `backup_restore_in_place`
    as the SP-C VERIFY step, so re-baselining first would make that verify
    trivially pass and let `release_host` lift isolation on a host whose data
    was never recovered. This is therefore a separate, explicitly-invoked
    action, for use once a human has confirmed the host really is clean.

    Scoped to `_watched_paths()` for the same reason `canary_status()` is
    (F6): entries for a profile the agent no longer watches are not ours to
    rewrite, and must not be resurrected on disk.

    Returns {'rebaselined': [paths], 'count': int}.
    """
    registry = _load_registry()
    if not registry:
        return {'rebaselined': [], 'count': 0}
    scope = {_norm_path(d) for d in _watched_paths() if os.path.isdir(d)}
    done = []
    for path in list(registry):
        if _norm_path(os.path.dirname(path)) not in scope:
            continue
        try:
            _clear_file_attrs(path)
            with open(path, 'wb') as fh:
                fh.write(_CANARY_CONTENT)
            if os.name == 'nt':
                try:
                    subprocess.run(['attrib', '+h', path],
                                   check=False, capture_output=True)
                except Exception:  # noqa: BLE001
                    pass
            registry[path] = _hash(_CANARY_CONTENT)
            done.append(path)
        except OSError as exc:
            logger.warning('ransomware_monitor: could not rebaseline %s: %s', path, exc)
    if done:
        _save_registry(registry)
        logger.info('ransomware_monitor: rebaselined %d canaries', len(done))
    return {'rebaselined': done, 'count': len(done)}


def _check_canaries(directory: str, registry: dict, now: float,
                    signals: list) -> None:
    """For each registered canary in *directory*, check hash; update signals."""
    dir_key = f'canary:{directory}'
    tampered = False

    for name in _CANARY_NAMES[:_CANARIES_PER_DIR]:
        path = os.path.join(directory, name)
        key = path
        if key not in registry:
            continue  # not planted yet — planting happens next

        expected = registry[key]
        try:
            with open(path, 'rb') as fh:
                actual = _hash(fh.read())
            if actual != expected:
                tampered = True
                logger.warning('ransomware_monitor: canary hash mismatch: %s', path)
        except FileNotFoundError:
            tampered = True
            logger.warning('ransomware_monitor: canary deleted: %s', path)
        except OSError as exc:
            # Unreadable this scan — do NOT treat as tampered; keep prior state.
            logger.warning('ransomware_monitor: could not read canary %s: %s', path, exc)

    ev = _transition(dir_key, tampered, now)
    if ev:
        status = 'firing' if ev == 'fire' else 'resolved'
        if status == 'firing':
            detail = (f'One or more canary files in {directory} have been '
                      'tampered with or deleted — possible ransomware activity.')
        else:
            detail = f'Canary files in {directory} appear intact again.'
        signals.append(_signal(
            'CRITICAL', 'ransomware_canary',
            _title_canary(directory),
            detail,
            status=status,
        ))


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------

def scan(now: float = None) -> list:
    """Run canary checks; return list of signal dicts to emit."""
    if not enabled():
        return []
    if now is None:
        now = time.time()

    registry = _load_registry()
    registry_dirty = False
    signals: list = []

    for directory in _watched_paths():
        if not os.path.isdir(directory):
            logger.debug('ransomware_monitor: skipping non-existent dir: %s', directory)
            continue
        try:
            # Always check existing canaries first, then (re-)plant any missing.
            _check_canaries(directory, registry, now, signals)
            if _plant_canaries(directory, registry):
                registry_dirty = True
        except Exception as exc:  # noqa: BLE001
            logger.exception('ransomware_monitor: unexpected error for %s: %s', directory, exc)

    if registry_dirty or not os.path.exists(_REGISTRY_PATH):
        _save_registry(registry)

    # Tier-2: mass-change heuristic (WARNING, lower confidence) — THROTTLED.
    # The full-tree walk is the expensive part; the 60s canary check above is
    # the primary detector, so we only walk every _MASS_CHANGE_SCAN_INTERVAL.
    global _last_mass_change_scan_at
    # First-call clause: run when _last is still the 0.0 sentinel (so a small
    # synthetic `now` in tests/first-boot can't make `now - 0.0` look "not
    # elapsed yet" and wrongly skip the very first walk) OR the interval has
    # genuinely elapsed.
    if _last_mass_change_scan_at == 0.0 or now - _last_mass_change_scan_at >= _MASS_CHANGE_SCAN_INTERVAL:
        _last_mass_change_scan_at = now
        try:
            canary_paths = set(registry.keys())
            count, label = _count_recent_changes(now, canary_paths)
            over = count >= _profile['threshold']
            t = _transition('mass_change', over, now)
            if t == 'fire':
                signals.append(_signal(
                    'WARNING', 'ransomware_mass_change',
                    _title_mass_change(label or 'watched dirs'),
                    f'{count} files modified within {_MASS_CHANGE_WINDOW}s'
                    f' (threshold {_profile["threshold"]})',
                ))
            elif t == 'resolve':
                signals.append(_signal(
                    'WARNING', 'ransomware_mass_change',
                    _title_mass_change(label or 'watched dirs'),
                    'mass-change burst subsided',
                    status='resolved',
                ))
        except Exception as exc:  # noqa: BLE001
            logger.exception('ransomware_monitor: mass-change heuristic error: %s', exc)

    return signals
