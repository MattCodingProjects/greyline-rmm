"""Tests for the platform-pure Windows install/uninstall command sequencing.

No win32 imports and no real `sc` calls — every side effect is injected, so these
run on macOS/Linux/CI and assert the exact ordered command sequence.
"""
from types import SimpleNamespace
import windows_install as wi


class _Rec:
    """Records run/copy/makedirs calls; `sc query` returns query_rc."""
    def __init__(self, query_rc=0):
        self.calls = []
        self.query_rc = query_rc

    def run(self, args):
        self.calls.append(("run", list(args)))
        rc = self.query_rc if list(args[:2]) == ["sc", "query"] else 0
        return SimpleNamespace(returncode=rc)

    def copy(self, src, dst):
        self.calls.append(("copy", src, dst))

    def makedirs(self, path, exist_ok=False):
        self.calls.append(("makedirs", path))

    def sleep(self, secs):
        self.calls.append(("sleep", secs))


def _verbs(rec):
    """Flatten run() calls to their first two tokens for order assertions."""
    out = []
    for c in rec.calls:
        if c[0] == "run":
            out.append(tuple(c[1][:2]))
        else:
            out.append((c[0], c[1]))
    return out


def test_copies_exe_to_program_files_when_run_from_elsewhere():
    rec = _Rec(query_rc=1)  # no existing service
    wi.converge_and_install_service(
        exe_src=r"C:\Users\matt\Downloads\GreylineAgent.exe",
        run=rec.run, copy=rec.copy, makedirs=rec.makedirs, sleep=rec.sleep,
    )
    assert ("makedirs", wi.INSTALL_DIR) in _verbs(rec)
    assert ("copy", r"C:\Users\matt\Downloads\GreylineAgent.exe", wi.INSTALL_EXE) in rec.calls


def test_skips_copy_when_exe_already_in_place():
    rec = _Rec(query_rc=1)
    wi.converge_and_install_service(
        exe_src=wi.INSTALL_EXE, run=rec.run, copy=rec.copy, makedirs=rec.makedirs, sleep=rec.sleep,
    )
    assert not any(c[0] == "copy" for c in rec.calls)


def test_skips_copy_is_case_insensitive():
    rec = _Rec(query_rc=1)
    wi.converge_and_install_service(
        exe_src=wi.INSTALL_EXE.lower(), run=rec.run, copy=rec.copy, makedirs=rec.makedirs, sleep=rec.sleep,
    )
    assert not any(c[0] == "copy" for c in rec.calls)


def test_registers_service_against_program_files_exe_not_source():
    rec = _Rec(query_rc=1)
    wi.converge_and_install_service(
        exe_src=r"C:\Users\matt\Downloads\GreylineAgent.exe",
        run=rec.run, copy=rec.copy, makedirs=rec.makedirs, sleep=rec.sleep,
    )
    install_calls = [c[1] for c in rec.calls if c[0] == "run" and c[1][0] == wi.INSTALL_EXE]
    assert install_calls == [[wi.INSTALL_EXE, "--install-service"]]
    # the throwaway source path is never used to register the service
    assert not any(c[0] == "run" and c[1][0].lower().endswith(r"\downloads\greylineagent.exe")
                   for c in rec.calls)


def test_reconciles_stale_service_before_create():
    rec = _Rec(query_rc=0)  # existing service present
    wi.converge_and_install_service(
        exe_src=wi.INSTALL_EXE, run=rec.run, copy=rec.copy, makedirs=rec.makedirs, sleep=rec.sleep,
    )
    v = _verbs(rec)
    assert ("sc", "stop") in v
    assert ("sc", "delete") in v
    # stop + delete must precede the install-service registration
    assert v.index(("sc", "delete")) < v.index((wi.INSTALL_EXE, "--install-service"))


def test_no_stop_delete_when_no_existing_service():
    rec = _Rec(query_rc=1)
    wi.converge_and_install_service(
        exe_src=wi.INSTALL_EXE, run=rec.run, copy=rec.copy, makedirs=rec.makedirs, sleep=rec.sleep,
    )
    v = _verbs(rec)
    assert ("sc", "stop") not in v
    assert ("sc", "delete") not in v


def test_configures_autostart_failure_and_start():
    rec = _Rec(query_rc=1)
    wi.converge_and_install_service(
        exe_src=wi.INSTALL_EXE, run=rec.run, copy=rec.copy, makedirs=rec.makedirs, sleep=rec.sleep,
    )
    raw = [c[1] for c in rec.calls if c[0] == "run"]
    assert ["sc", "config", wi.SERVICE_NAME, "start=", "auto"] in raw
    assert ["sc", "failure", wi.SERVICE_NAME, "reset=", "86400",
            "actions=", "restart/15000/restart/15000/restart/15000"] in raw
    assert ["sc", "start", wi.SERVICE_NAME] in raw
    # start is the last command
    assert raw[-1] == ["sc", "start", wi.SERVICE_NAME]


def test_settles_between_delete_and_register():
    rec = _Rec(query_rc=0)  # existing service -> reconcile path runs
    wi.converge_and_install_service(
        exe_src=wi.INSTALL_EXE, run=rec.run, copy=rec.copy,
        makedirs=rec.makedirs, sleep=rec.sleep,
    )
    kinds = [c[0] if c[0] != "run" else tuple(c[1][:2]) for c in rec.calls]
    i_delete = kinds.index(("sc", "delete"))
    i_register = kinds.index((wi.INSTALL_EXE, "--install-service"))
    # at least one sleep occurs after delete and before the re-register
    assert any(c[0] == "sleep" for c in rec.calls[i_delete + 1:i_register])


def test_stops_running_service_before_copying_new_exe():
    """Upgrade path: a running service holds INSTALL_EXE locked on Windows, so the
    stop+delete MUST precede the copy or the copy hits a sharing violation."""
    rec = _Rec(query_rc=0)  # service already installed and running
    wi.converge_and_install_service(
        exe_src=r"C:\Users\matt\Downloads\GreylineAgent.exe",
        run=rec.run, copy=rec.copy, makedirs=rec.makedirs, sleep=rec.sleep,
    )
    kinds = [c[0] if c[0] != "run" else tuple(c[1][:2]) for c in rec.calls]
    i_delete = kinds.index(("sc", "delete"))
    i_copy = next(i for i, c in enumerate(rec.calls) if c[0] == "copy")
    assert i_delete < i_copy, "service must be stopped+deleted before the exe is overwritten"


def test_plan_interactive_action_routes_fresh_onboard_upgrade_and_noop():
    # not onboarded -> first-run setup
    assert wi.plan_interactive_action(exe_src=r"C:\Users\matt\Downloads\GreylineAgent.exe",
                                      onboarded=False) == "onboard"
    # onboarded + a freshly downloaded (different) exe -> upgrade the install
    assert wi.plan_interactive_action(exe_src=r"C:\Users\matt\Downloads\GreylineAgent.exe",
                                      onboarded=True) == "upgrade"
    # onboarded + running the already-installed exe -> nothing to do
    assert wi.plan_interactive_action(exe_src=wi.INSTALL_EXE, onboarded=True) == "already_installed"
    assert wi.plan_interactive_action(exe_src=wi.INSTALL_EXE.lower(), onboarded=True) == "already_installed"


class _URec:
    """Records uninstall side effects."""
    def __init__(self):
        self.calls = []
        self.dirs = set()

    def run(self, args):
        self.calls.append(("run", list(args)))
        return SimpleNamespace(returncode=0)

    def rmtree(self, path, ignore_errors=False):
        self.calls.append(("rmtree", path))

    def isdir(self, path):
        return path in self.dirs


def test_uninstall_stops_deletes_service_then_removes_both_dirs():
    rec = _URec()
    rec.dirs = {wi.INSTALL_DIR, wi.CONFIG_DIR}
    wi.uninstall(run=rec.run, rmtree=rec.rmtree, isdir=rec.isdir)
    seq = [c for c in rec.calls]
    # service stop + delete come before any rmtree
    run_verbs = [tuple(c[1][:2]) for c in seq if c[0] == "run"]
    assert ("sc", "stop") in run_verbs
    assert ("sc", "delete") in run_verbs
    removed = [c[1] for c in seq if c[0] == "rmtree"]
    assert wi.INSTALL_DIR in removed and wi.CONFIG_DIR in removed
    first_rmtree = next(i for i, c in enumerate(seq) if c[0] == "rmtree")
    last_run = max(i for i, c in enumerate(seq) if c[0] == "run" and tuple(c[1][:2]) == ("sc", "delete"))
    assert last_run < first_rmtree


def test_uninstall_tolerates_absent_dirs():
    rec = _URec()
    rec.dirs = set()  # nothing installed
    wi.uninstall(run=rec.run, rmtree=rec.rmtree, isdir=rec.isdir)
    assert not any(c[0] == "rmtree" for c in rec.calls)  # nothing to remove
    # service stop/delete still attempted (best-effort)
    assert any(c[0] == "run" and c[1][:2] == ["sc", "delete"] for c in rec.calls)
