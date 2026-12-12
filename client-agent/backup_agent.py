"""Client backup engine (SP-1, level=data).

Runs restic against a per-client immutable R2 repo. On Windows, takes a VSS
snapshot first so open files and databases back up consistently. Credentials
(repo password + APPEND-ONLY R2 keys) are delivered at runtime via configure();
never persisted here and never logged.
"""
from __future__ import annotations
import json
import logging
import math
import os
import platform
import re
import shutil
import tempfile

logger = logging.getLogger(__name__)
_IS_WINDOWS = platform.system() == 'Windows'

# ── Backup cadence across restarts (F7) ───────────────────────────────────
# The backup loop used to measure its interval from PROCESS START, so every
# agent restart triggered a fresh backup regardless of when the last one ran.
# The last SUCCESSFUL backup time is persisted here instead, next to the repo
# pin, so cadence survives restarts and crash-loops.
try:
    import config as _config
    _LAST_SUCCESS_PATH = os.path.join(
        os.path.dirname(_config.CONFIG_PATH), '.backup_last_success.json')
except Exception:  # keep the module importable standalone (tests, tooling)
    _LAST_SUCCESS_PATH = os.path.join(os.path.expanduser('~'), '.backup_last_success.json')


def backup_due(now, last_success, interval):
    """True when a scheduled backup should run.

    Pure so the cadence decision is testable without running the loop.
    Fails OPEN (returns True) on anything unusable — a missing, corrupt, or
    future-dated stamp. An extra backup is a cost; a silently skipped one is
    a missing recovery point.
    """
    try:
        interval = float(interval)
    except (TypeError, ValueError):
        return True
    if interval <= 0:
        return True
    if last_success is None:
        return True
    try:
        last = float(last_success)
    except (TypeError, ValueError):
        return True
    # NaN/inf, negative, or a stamp from the future (clock moved back).
    if not math.isfinite(last) or last < 0 or last > float(now):
        return True
    return (float(now) - last) >= interval


def seconds_until_due(now, last_success, interval):
    """Seconds to wait before the next scheduled backup; 0.0 when due now.

    Only used to shorten a not-due wait. After an actual attempt the loop
    still sleeps a full interval, so a persistently failing repo keeps its
    existing once-per-interval retry cadence rather than being hammered.
    """
    if backup_due(now, last_success, interval):
        return 0.0
    return max(0.0, (float(last_success) + float(interval)) - float(now))


def load_last_backup_success():
    """Epoch seconds of the last successful backup, or None if unknown."""
    try:
        with open(_LAST_SUCCESS_PATH) as fh:
            value = json.load(fh).get('lastSuccessAt')
        return float(value) if value is not None else None
    except Exception:
        return None


def record_backup_success(when):
    """Persist the last successful backup time. Never raises — a failure to
    record must not take the backup loop down (worst case: an extra backup)."""
    try:
        os.makedirs(os.path.dirname(_LAST_SUCCESS_PATH), exist_ok=True)
        with open(_LAST_SUCCESS_PATH, 'w') as fh:
            json.dump({'lastSuccessAt': float(when)}, fh)
    except Exception as e:
        logger.warning('could not record last backup success: %s', e)

_profile = None
_credentials = None
_result_sink = None
_SNAPSHOT_RE = re.compile(r'snapshot ([0-9a-f]{6,}) saved', re.IGNORECASE)


def set_result_sink(fn):
    """Register a callback that receives the structured backup result dict
    (used to emit backup_result for action-triggered runs/checks)."""
    global _result_sink
    _result_sink = fn


def _emit_result(res):
    if _result_sink:
        try:
            _result_sink(res)
        except Exception:
            logger.exception('backup result sink failed')


def configure(profile, credentials):
    """Stash the active backupProfile + credentials (called from on_config_update)."""
    global _profile, _credentials
    _profile = profile if isinstance(profile, dict) else None
    _credentials = credentials if isinstance(credentials, dict) else None


def get_profile():
    """Current backup profile (or None). Public accessor so callers don't reach
    into the module global."""
    return _profile


def set_credentials(credentials):
    """Update credentials without touching the active profile (creds-only push)."""
    global _credentials
    _credentials = credentials if isinstance(credentials, dict) else None


def _run(argv, env=None, timeout=None):
    from action_handler import _run as base_run
    return base_run(argv, timeout=timeout, env=env)


def _restic_env():
    c = _credentials
    return {
        'RESTIC_REPOSITORY': c['repoUrl'],
        'RESTIC_PASSWORD': c['resticPassword'],
        'AWS_ACCESS_KEY_ID': c['r2KeyId'],
        'AWS_SECRET_ACCESS_KEY': c['r2Secret'],
    }


def r2_host() -> str | None:
    """Parse the R2 endpoint host from the active restic repoUrl, or None.

    repoUrl forms: 's3:https://<acct>.r2.cloudflarestorage.com/<bucket>' or
    's3:<acct>.r2.cloudflarestorage.com/<bucket>'. Returns just the host.
    """
    c = _credentials
    if not c or not c.get('repoUrl'):
        return None
    url = c['repoUrl']
    rest = url.split(':', 1)[1] if url.startswith('s3:') else url
    rest = rest.split('://', 1)[-1]
    host = rest.split('/', 1)[0].split(':', 1)[0]
    return host or None


def _active_repo_identity():
    """{endpoint, bucket} parsed from the active repoUrl, or None. Used to compare the
    monitor-supplied repo against the PSR-signed pinned descriptor (C1)."""
    c = _credentials
    if not c or not c.get('repoUrl'):
        return None
    url = c['repoUrl']
    rest = url.split(':', 1)[1] if url.startswith('s3:') else url
    rest = rest.split('://', 1)[-1]
    parts = rest.split('/', 1)
    # Use the FULL host segment (no ':port' strip): compare the exact bytes we hand to
    # restic against the pinned endpoint, so a crafted 'host:@evil' suffix can't parse to
    # a clean host and slip past the pin check (C2). Legit R2 endpoints carry no port.
    endpoint = parts[0]
    bucket = parts[1].split('?', 1)[0].strip('/') if len(parts) > 1 else ''
    return {'endpoint': endpoint, 'bucket': bucket} if endpoint and bucket else None


def _assert_pinned_repo():
    """None if the active repo matches the PSR-signed pinned descriptor; an error string
    otherwise (no pin => subsystem not provisioned; mismatch => repo not authenticated).
    Backup and restore both refuse when this returns non-None, so a compromised monitor
    can neither redirect backups (exfil) nor restores (RCE)."""
    import backup_pin
    import config
    pinned = backup_pin.pinned_repo(config.BACKUP_PIN_PATH)
    if not pinned:
        return 'backup repo not provisioned (no authenticated descriptor pinned)'
    if _active_repo_identity() != pinned:
        return 'backup repo not authenticated (active repo does not match the pinned descriptor)'
    return None


def _vss_snapshot(paths):
    """Return (snapshot_paths, cleanup_fn). Windows-only; the REAL diskshadow/
    vshadow implementation is filled in during the Windows smoke (Task 9).
    Patched in tests."""
    return (list(paths), lambda: None)


def _precheck():
    if not _IS_WINDOWS:
        return 'backup unsupported off Windows (SP-1 is Windows-first)'
    if not _credentials:
        return 'no backup credentials delivered'
    if not _profile or not _profile.get('paths'):
        return 'no backup profile/paths configured'
    return None


def run_backup():
    err = _precheck()
    if err:
        return {'status': 'failed', 'kind': 'backup', 'error': err}
    err = _assert_pinned_repo()
    if err:
        return {'status': 'failed', 'kind': 'backup', 'error': err}
    snap_paths, cleanup = _vss_snapshot(_profile['paths'])
    try:
        r = _run(['restic', 'backup', '--json', *snap_paths], env=_restic_env(), timeout=3600)
        if (r.get('exitCode') or 0) != 0:
            return {'status': 'failed', 'kind': 'backup', 'error': (r.get('stderr') or 'restic backup failed')[:500]}
        m = _SNAPSHOT_RE.search(r.get('stdout') or '')
        snapshot_id = m.group(1) if m else None
        if snapshot_id is None:
            logger.warning('restic backup succeeded but no snapshot id parsed from output')
        return {'status': 'ok', 'kind': 'backup', 'snapshotId': snapshot_id}
    finally:
        try:
            cleanup()
        except Exception:
            logger.exception('VSS cleanup failed')


def run_check():
    if not _IS_WINDOWS:
        return {'status': 'failed', 'kind': 'check', 'error': 'unsupported off Windows'}
    if not _credentials:
        return {'status': 'failed', 'kind': 'check', 'error': 'no backup credentials delivered'}
    r = _run(['restic', 'check'], env=_restic_env(), timeout=600)
    if (r.get('exitCode') or 0) != 0:
        return {'status': 'integrity_failed', 'kind': 'check', 'error': (r.get('stderr') or 'restic check failed')[:500]}
    return {'status': 'ok', 'kind': 'check'}


def backup_run(payload):
    from action_handler import _ok, _err
    res = run_backup()
    _emit_result(res)
    return _ok(res.get('snapshotId') or '', res.get('error') or '', 0) if res['status'] == 'ok' \
        else _err(res.get('error') or 'backup failed')


def backup_check(payload):
    from action_handler import _ok, _err
    res = run_check()
    _emit_result(res)
    return _ok('', res.get('error') or '', 0) if res['status'] == 'ok' else _err(res.get('error') or 'check failed')


# Restore-to-staging safety guard (SP-2).


def _default_restore_root() -> str:
    """Default staging directory for restores (platform-specific)."""
    return r'C:\GreylineRestore' if _IS_WINDOWS else '/var/tmp/greyline-restore'


def _restore_target(profile: dict, snapshot_id: str) -> str:
    """Build restore staging path from profile root + snapshot ID."""
    root = (profile or {}).get('restoreRoot') or _default_restore_root()
    sid = re.sub(r'[^A-Za-z0-9]', '', snapshot_id or 'latest') or 'latest'
    return os.path.join(root, sid)


def _is_subpath(child: str, parent: str) -> bool:
    """True if child is strictly inside parent (not equal)."""
    try:
        return os.path.commonpath([child, parent]) == parent and child != parent
    except ValueError:
        return False  # different drives on Windows -> not related


def _assert_safe_target(target: str, source_paths: list) -> None:
    """Refuse any staging target that overlaps a backed-up source path.

    This ensures a restore-to-staging can never silently overwrite live data.
    Raises ValueError if target equals, is inside, or is an ancestor of any source.
    """
    t = os.path.normcase(os.path.abspath(target))
    for s in source_paths or []:
        sp = os.path.normcase(os.path.abspath(s))
        if t == sp or _is_subpath(t, sp) or _is_subpath(sp, t):
            raise ValueError(f'unsafe restore target {target} overlaps source {s}')


_FORBIDDEN_ROOTS_WINDOWS = [
    r'C:\Windows', r'C:\Program Files', r'C:\Program Files (x86)',
    r'C:\ProgramData', r'C:\inetpub',  # inetpub covers the IIS web root
]
# NOTE: '/' is intentionally NOT listed — every absolute posix path is a subpath of
# it, so listing it would reject EVERY restore (incl. the default staging root). The
# bare filesystem-root case is handled by the dirname(r)==r guard below.
_FORBIDDEN_ROOTS_POSIX = [
    '/etc', '/bin', '/sbin', '/usr', '/boot', '/lib', '/lib64',
    '/System', '/Library', '/private', '/var/www',  # /var/www = common web root
]
_FORBIDDEN_RESTORE_ROOTS = _FORBIDDEN_ROOTS_WINDOWS if _IS_WINDOWS else _FORBIDDEN_ROOTS_POSIX


def _assert_safe_restore_root(root: str) -> None:
    """Confine a caller-supplied restoreRoot away from protected system locations.

    _assert_safe_target only prevents overlap with backup SOURCES; it is not a jail.
    A malicious/mistaken restoreRoot (a system dir, a web root) would otherwise let
    restic drop attacker-named files there. Raises ValueError for a filesystem root or
    any listed protected location (or a parent/child of one). This is a best-effort
    denylist of the highest-risk locations, NOT an exhaustive jail — per-user autorun
    paths (Startup folders) vary and are not enumerable here; the primary protection is
    that restoreRoot comes from the operator-set backup profile, not arbitrary input.
    """
    if not isinstance(root, str) or not root.strip():
        raise ValueError('restoreRoot must be a non-empty path')
    r = os.path.normcase(os.path.abspath(root))
    if os.path.dirname(r) == r:
        raise ValueError(f'restoreRoot {root} may not be a filesystem root')
    for p in _FORBIDDEN_RESTORE_ROOTS:
        fp = os.path.normcase(os.path.abspath(p))
        if r == fp or _is_subpath(r, fp) or _is_subpath(fp, r):
            raise ValueError(f'restoreRoot {root} is a protected system location')


def _restore_precheck():
    if not _credentials:
        return 'no backup credentials delivered'
    return None


def list_snapshots():
    """List available restic snapshots. Returns {status:'ok', snapshots:[...]} or {status:'failed', error:...}."""
    err = _restore_precheck()
    if err:
        return {'status': 'failed', 'error': err}
    r = _run(['restic', 'snapshots', '--json'], env=_restic_env(), timeout=120)
    if (r.get('exitCode') or 0) != 0:
        return {'status': 'failed', 'error': (r.get('stderr') or 'restic snapshots failed')[:500]}
    try:
        raw = json.loads(r.get('stdout') or '[]')
    except Exception:
        return {'status': 'failed', 'error': 'could not parse snapshots'}
    snaps = [{'id': (s.get('short_id') or (s.get('id') or '')[:8]),
              'time': s.get('time'),
              'paths': s.get('paths', [])} for s in raw][-50:]
    return {'status': 'ok', 'snapshots': snaps}


def _is_safe_snapshot_id(snapshot_id) -> bool:
    """A restic snapshot id or the literal 'latest'. Anchored-alphanumeric so a
    leading-dash value can't be read as a restic flag (argv option-injection).
    Defense-in-depth: the server validates too, but the agent re-checks so a
    validation bypass upstream can't reach restic (mirrors restore_in_place)."""
    s = (snapshot_id or '').strip()
    return s.lower() == 'latest' or bool(re.match(r'^[A-Za-z0-9]{6,64}$', s))


def test_restore(snapshot_id='latest'):
    """Restore snapshot to a temp dir with --verify, then discard. Returns {status, verified?} or {status:'failed', error:...}."""
    err = _restore_precheck()
    if err:
        return {'status': 'failed', 'error': err}
    if not _is_safe_snapshot_id(snapshot_id):
        return {'status': 'error', 'error': 'snapshotId must be "latest" or match ^[A-Za-z0-9]{6,64}$'}
    tmp = tempfile.mkdtemp(prefix='greyline-testrestore-')
    try:
        r = _run(['restic', 'restore', snapshot_id, '--target', tmp, '--verify'],
                 env=_restic_env(), timeout=3600)
        if (r.get('exitCode') or 0) != 0:
            return {'status': 'failed', 'error': (r.get('stderr') or 'restore --verify failed')[:500]}
        return {'status': 'ok', 'verified': True}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def restore_to_staging(snapshot_id='latest'):
    """Restore snapshot to a persistent staging directory. Fail-closed if target overlaps a source path."""
    err = _restore_precheck()
    if err:
        return {'status': 'failed', 'error': err}
    if not _is_safe_snapshot_id(snapshot_id):
        return {'status': 'error', 'error': 'snapshotId must be "latest" or match ^[A-Za-z0-9]{6,64}$'}
    profile = _profile or {}
    root = (profile.get('restoreRoot') or _default_restore_root())
    target = _restore_target(profile, snapshot_id)
    try:
        _assert_safe_restore_root(root)             # jail: no system/root locations
        _assert_safe_target(target, profile.get('paths') or [])  # no overlap with sources
    except ValueError as e:
        return {'status': 'error', 'error': str(e)}
    err = _assert_pinned_repo()  # authenticated-repo gate, just before restic touches R2
    if err:
        return {'status': 'error', 'error': err}
    os.makedirs(target, exist_ok=True)
    r = _run(['restic', 'restore', snapshot_id, '--target', target], env=_restic_env(), timeout=3600)
    if (r.get('exitCode') or 0) != 0:
        return {'status': 'failed', 'error': (r.get('stderr') or 'restore failed')[:500]}
    return {'status': 'ok', 'target': target}


def _snapshot_source_paths(snapshot_id: str) -> list:
    """Absolute source paths recorded in *snapshot_id*, or [] if unknown.

    Read from the snapshot itself rather than the configured profile: the
    profile can drift after a snapshot is taken, and restoring to the wrong
    place is exactly the failure this guards against.
    """
    res = list_snapshots()
    if res.get('status') != 'ok':
        return []
    sid = (snapshot_id or '').strip().lower()
    for snap in res.get('snapshots') or []:
        got = str(snap.get('id') or '').lower()
        if got and (got == sid or sid.startswith(got) or got.startswith(sid)):
            return [p for p in (snap.get('paths') or []) if isinstance(p, str) and p.strip()]
    return []


def _inplace_restore_jobs(paths) -> list:
    """Map a snapshot's source *paths* to (restic subpath, --target) jobs that
    land the data back OVER the originals.

    restic stores a Windows path `C:\\Users\\x` as **`/C/Users/x`** — the drive
    letter becomes a leading path component. So `restic restore <id> --target
    C:\\` writes to `C:\\C\\Users\\x` and leaves the live data untouched while
    exiting 0 (F11, measured live 2026-07-29). Selecting the snapshot subpath
    (`<id>:/C`) strips that component so the restore lands correctly.

    POSIX paths carry no such component — `/home/x` under `--target /` is
    already correct — so a single root job covers every path.
    """
    if not _IS_WINDOWS:
        return [(None, '/')]
    jobs = []
    for p in paths or []:
        drive = os.path.splitdrive(p)[0]  # 'C:' for 'C:\\Users\\x'
        letter = drive[:1].upper()
        if not letter.isalpha():
            continue
        # Literal backslash, not os.sep: this branch is Windows semantics by
        # definition, and the Mac agent's suite exercises it with _IS_WINDOWS
        # patched True.
        job = ('/' + letter, letter + ':\\')
        if job not in jobs:
            jobs.append(job)
    return jobs


def _cmp_path(path: str) -> str:
    """Normalise a path for comparison (case-folds on Windows, identity on POSIX)."""
    return os.path.normcase(os.path.normpath(path))


def _restic_path_to_local(path: str) -> str:
    """Inverse of the drive mapping in `_inplace_restore_jobs`.

    restic stores `C:\\Users\\x` as `/C/Users/x`, so a listing has to be mapped
    back before it can be compared against what is on disk.
    """
    if not _IS_WINDOWS:
        return path
    parts = [p for p in path.replace('\\', '/').split('/') if p]
    if parts and len(parts[0]) == 1 and parts[0].isalpha():
        return os.path.join(parts[0].upper() + ':\\', *parts[1:])
    return path


def _snapshot_file_paths(snapshot_id: str):
    """Local absolute paths of the FILES in *snapshot_id*, or None if the
    snapshot cannot be listed. `restic ls --json` emits newline-delimited JSON:
    a header object, then one node per entry."""
    r = _run(['restic', 'ls', snapshot_id, '--json'], env=_restic_env(), timeout=900)
    if (r.get('exitCode') or 0) != 0:
        return None
    out = set()
    for line in (r.get('stdout') or '').splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            node = json.loads(line)
        except ValueError:
            continue
        if isinstance(node, dict) and node.get('type') == 'file' and node.get('path'):
            out.add(_cmp_path(_restic_path_to_local(node['path'])))
    return out


def _post_restore_artifacts(source_paths, snapshot_files):
    """Files under *source_paths* that the snapshot does NOT contain (F5).

    `restic restore` recreates the originals but does not remove files added
    after the snapshot, so ransomware's encrypted copies survive it — the
    2026-07-29 live run left 201 recovered files beside 204 `.lkfr`. This
    REPORTS them so an operator knows the host still holds encrypted debris.

    Deliberately read-only. Deleting them would mean the agent deleting user
    files by an attacker-chosen pattern — a destructive primitive that does not
    otherwise exist here, for a cleanup nuisance. Returns None when the snapshot
    could not be listed, so an unchecked host is never reported as a confident
    zero.
    """
    if snapshot_files is None:
        return None
    extra = []
    for root in source_paths or []:
        try:
            for dirpath, _dirs, files in os.walk(root):
                for name in files:
                    fpath = os.path.join(dirpath, name)
                    if _cmp_path(fpath) not in snapshot_files:
                        extra.append(fpath)
        except OSError:
            continue
    exts = {}
    for p in extra:
        ext = (os.path.splitext(p)[1] or '(none)').lower()
        exts[ext] = exts.get(ext, 0) + 1
    return {'count': len(extra), 'extensions': exts, 'sample': sorted(extra)[:20]}


def restore_in_place(snapshot_id: str) -> dict:
    """Restore a snapshot OVER the live source paths. The single deliberate
    bypass of the staging-only guard — permitted ONLY when the host is currently
    auto-IR-isolated. Requires an explicit snapshot_id (never 'latest').
    Windows-only.

    Restores per drive via `<id>:/<DRIVE>` (see `_inplace_restore_jobs`), then
    verifies the files actually materialised. A zero exit code is NOT evidence
    of recovery — restic exits 0 for a restore that landed somewhere else.
    """
    if not _IS_WINDOWS:
        return {'status': 'error', 'error': 'in-place restore is Windows-only'}
    err = _restore_precheck()
    if err:
        return {'status': 'failed', 'error': err}
    sid = (snapshot_id or '').strip()
    if not sid or sid.lower() == 'latest':
        return {'status': 'error', 'error': 'snapshotId required for in-place restore (no latest default)'}
    if not re.match(r'^[A-Za-z0-9]{6,64}$', sid):
        return {'status': 'error', 'error': 'snapshotId must match ^[A-Za-z0-9]{6,64}$'}
    import containment
    if not containment.is_isolated():
        return {'status': 'error', 'error': 'in-place restore refused: host is not auto-IR isolated'}
    err = _assert_pinned_repo()  # authenticated-repo gate, just before restic touches R2
    if err:
        return {'status': 'error', 'error': err}
    source_paths = _snapshot_source_paths(sid)
    jobs = _inplace_restore_jobs(source_paths)
    if not source_paths or not jobs:
        # Without the snapshot's own paths we cannot know which drive component
        # to strip; restoring anyway would silently write to the wrong place.
        return {'status': 'error',
                'error': 'in-place restore refused: could not determine snapshot source paths'}
    for subpath, target in jobs:
        selector = f'{sid}:{subpath}' if subpath else sid
        r = _run(['restic', 'restore', selector, '--target', target],
                 env=_restic_env(), timeout=3600)
        if (r.get('exitCode') or 0) != 0:
            return {'status': 'failed', 'error': (r.get('stderr') or 'in-place restore failed')[:500]}
    missing = [p for p in source_paths if not os.path.exists(p)]
    if len(missing) == len(source_paths):
        return {'status': 'failed',
                'error': 'in-place restore did not materialise any source path '
                         f'(checked {len(source_paths)}); restore may have landed elsewhere'}
    restored = [p for p in source_paths if p not in missing]
    # F5: report (never delete) the encrypted copies the restore could not
    # overwrite, so the operator knows the host is recovered but not yet tidy.
    artifacts = _post_restore_artifacts(restored, _snapshot_file_paths(sid))
    return {'status': 'ok', 'restored': True, 'restoredPaths': restored,
            'artifacts': artifacts if artifacts is not None
            else {'count': None, 'note': 'could not list snapshot contents — artifacts unchecked'}}


def backup_restore_in_place(payload: dict | None) -> dict:
    from action_handler import _ok, _err
    sid = (payload or {}).get('snapshotId')
    res = restore_in_place(sid)
    return _ok(json.dumps({'restored': res.get('restored', False)}), '', 0) if res['status'] == 'ok' \
        else _err(res.get('error') or 'in-place restore failed')


def backup_snapshots(payload):
    from action_handler import _ok, _err
    res = list_snapshots()
    return _ok(json.dumps(res['snapshots']), '', 0) if res['status'] == 'ok' \
        else _err(res.get('error') or 'snapshots failed')


def backup_test_restore(payload):
    from action_handler import _ok, _err
    sid = (payload or {}).get('snapshotId') or 'latest'
    res = test_restore(sid)
    return _ok(json.dumps({'verified': res.get('verified', False)}), '', 0) if res['status'] == 'ok' \
        else _err(res.get('error') or 'test restore failed')


def backup_restore(payload):
    from action_handler import _ok, _err
    sid = (payload or {}).get('snapshotId') or 'latest'
    res = restore_to_staging(sid)
    return _ok(json.dumps({'target': res.get('target', '')}), '', 0) if res['status'] == 'ok' \
        else _err(res.get('error') or 'restore failed')
