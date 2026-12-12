"""Platform-pure Windows install/uninstall sequencing for the Greyline agent.

This module performs no Windows API calls itself — callers inject `run`, `copy`,
`makedirs`, `sleep` (install) and `run`, `rmtree`, `isdir` (uninstall). That keeps
the exact `sc`/copy/rmtree command sequence unit-testable on any OS and free of
win32 imports. agent.py wires the real subprocess/shutil/time callables in.

The functions are best-effort and do NOT catch errors: a non-elevated launch will
raise (e.g. PermissionError on the copy, or a failing `sc` call) — the caller in
agent.py is responsible for catching that and degrading to a foreground run.

Canonical layout (mirrors install/install-win.ps1):
  exe   -> C:\\Program Files\\Greyline\\GreylineAgent.exe   (immutable program file)
  state -> C:\\ProgramData\\Greyline\\ (.env + .agent_id)   (mutable, LocalSystem-writable)
"""
import time
INSTALL_DIR = r"C:\Program Files\Greyline"
INSTALL_EXE = r"C:\Program Files\Greyline\GreylineAgent.exe"
CONFIG_DIR = r"C:\ProgramData\Greyline"
SERVICE_NAME = "GreylineAgent"


def _samepath(a, b):
    """Case- and separator-insensitive compare of two Windows paths.

    These are always Windows paths, so we fold case + normalize slashes
    explicitly rather than via os.path.normcase (which is a no-op on POSIX,
    so the comparison would otherwise differ between the macOS test runner
    and Windows production).
    """
    def _norm(p):
        return p.replace("/", "\\").rstrip("\\").lower()
    return _norm(a) == _norm(b)


def plan_interactive_action(*, exe_src, onboarded):
    """Decide what an interactively double-clicked exe should do.

    - not onboarded            -> "onboard"            (show first-run setup)
    - onboarded, newer exe     -> "upgrade"            (converge + restart service)
    - onboarded, installed exe -> "already_installed"  (nothing to do)

    The upgrade case is the fix for "GUI self-install doesn't restart a running
    agent": double-clicking a freshly downloaded build on an already-enrolled
    device now reinstalls it over the running service instead of dead-ending on
    an "installed and running" dialog.
    """
    if not onboarded:
        return "onboard"
    if _samepath(exe_src, INSTALL_EXE):
        return "already_installed"
    return "upgrade"


def converge_and_install_service(*, exe_src, run, copy, makedirs, sleep=time.sleep):
    """Ensure the exe lives at INSTALL_EXE, then (re)register + start the service.

    - exe_src: path of the currently-running exe (sys.executable).
    - run(args): subprocess.run-like; returns an object with `.returncode`.
    - copy(src, dst): file copy (shutil.copy2).
    - makedirs(path, exist_ok=...): directory create (os.makedirs).

    Reconciles a pre-existing service (stop + delete) rather than skipping, then
    registers via the proven pywin32 `--install-service` path on the *canonical*
    exe, configures auto-start + auto-restart-on-failure, and starts it.

    Order matters: a *running* service holds INSTALL_EXE open, so the stop+delete
    must happen BEFORE the copy or an upgrade overwrite hits a sharing violation.
    On a fresh install the query returns non-zero and the stop/delete is skipped,
    so the copy still succeeds.
    """
    # 1. Reconcile a stale/running service FIRST — this releases the lock the
    # running service holds on INSTALL_EXE so step 2 can overwrite it.
    # sc delete only *marks* for deletion; settle (mirrors install-win.ps1's
    # Start-Sleep) so the re-register below doesn't hit error 1072.
    if run(["sc", "query", SERVICE_NAME]).returncode == 0:
        run(["sc", "stop", SERVICE_NAME])
        sleep(2)
        run(["sc", "delete", SERVICE_NAME])
        sleep(1)

    # 2. Converge the exe to Program Files (skip if it's already the canonical exe).
    if not _samepath(exe_src, INSTALL_EXE):
        makedirs(INSTALL_DIR, exist_ok=True)
        copy(exe_src, INSTALL_EXE)

    # 3. Register against the canonical exe (pywin32 HandleCommandLine "install").
    run([INSTALL_EXE, "--install-service"])
    run(["sc", "config", SERVICE_NAME, "start=", "auto"])
    run(["sc", "failure", SERVICE_NAME, "reset=", "86400",
         "actions=", "restart/15000/restart/15000/restart/15000"])

    # 4. Start it now.
    run(["sc", "start", SERVICE_NAME])


def uninstall(*, run, rmtree, isdir):
    """Clean removal: stop + delete the service, then remove both Greyline dirs.

    Best-effort throughout (mirrors install/uninstall-win.ps1's Continue policy):
    a missing service or directory is not an error. Self-contained so a customer
    holding only GreylineAgent.exe can run `GreylineAgent.exe --uninstall`.
    """
    run(["sc", "stop", SERVICE_NAME])
    run(["sc", "delete", SERVICE_NAME])
    for d in (INSTALL_DIR, CONFIG_DIR):
        if isdir(d):
            rmtree(d, ignore_errors=True)
