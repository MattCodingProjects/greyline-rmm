import sys
import pytest

win32 = pytest.importorskip("win32serviceutil", reason="Windows-only test")


def test_service_class_has_required_metadata():
    from windows_service import GreylineService
    assert GreylineService._svc_name_ == "GreylineAgent"
    assert "Greyline" in GreylineService._svc_display_name_
    # service must specify it runs as LocalSystem (the default for non-user services)
    assert hasattr(GreylineService, "SvcDoRun")
    assert hasattr(GreylineService, "SvcStop")


def test_main_dispatches_to_handle_command_line(monkeypatch):
    called = {}

    def fake_handle(cls):
        called["cls"] = cls

    monkeypatch.setattr("win32serviceutil.HandleCommandLine", fake_handle)
    from windows_service import main, GreylineService
    main()
    assert called["cls"] is GreylineService


def test_run_as_service_hosts_dispatcher(monkeypatch):
    """When the SCM launches the exe, run_as_service must host GreylineService
    on the service control dispatcher (the path that was missing before)."""
    import servicemanager
    calls = {}
    monkeypatch.setattr(servicemanager, "Initialize", lambda: calls.setdefault("init", True))
    monkeypatch.setattr(servicemanager, "PrepareToHostSingle", lambda cls: calls.setdefault("host", cls))
    monkeypatch.setattr(servicemanager, "StartServiceCtrlDispatcher", lambda: calls.setdefault("dispatch", True))

    from windows_service import run_as_service, GreylineService
    assert run_as_service() is True
    assert calls["host"] is GreylineService
    assert calls["dispatch"] is True


def test_run_as_service_returns_false_when_not_started_by_scm(monkeypatch):
    """If the exe is double-clicked rather than SCM-launched, the dispatcher
    raises winerror 1063 and run_as_service must report False (caller then
    falls back to a foreground run) rather than crash."""
    import servicemanager
    import win32service
    monkeypatch.setattr(servicemanager, "Initialize", lambda: None)
    monkeypatch.setattr(servicemanager, "PrepareToHostSingle", lambda cls: None)

    err = win32service.error(1063, "StartServiceCtrlDispatcher", "not started by SCM")
    def raise_1063():
        raise err
    monkeypatch.setattr(servicemanager, "StartServiceCtrlDispatcher", raise_1063)

    from windows_service import run_as_service
    assert run_as_service() is False
