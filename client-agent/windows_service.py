"""Windows Service wrapper for the Greyline agent.

Installed once during enrollment (`greyline-agent.exe --install-service`)
running as LocalSystem. Auto-starts on boot. Subsequent agent ops have
admin privilege without per-call elevation.

This module is a thin shell — the real agent loop is in agent.py.
"""

import sys


def main():
    """Entry point for `python -m windows_service` or `greyline-agent.exe`."""
    import win32serviceutil  # imported here so the file imports on non-Windows
    win32serviceutil.HandleCommandLine(GreylineService)


# Define the class only on Windows so non-Windows imports don't crash on
# class-body win32service references. We still expose GreylineService at
# module level for `import windows_service; windows_service.GreylineService`.
if sys.platform == "win32":
    import socket
    import threading
    import servicemanager
    import win32event
    import win32service
    import win32serviceutil

    class GreylineService(win32serviceutil.ServiceFramework):
        _svc_name_ = "GreylineAgent"
        _svc_display_name_ = "Greyline Endpoint Agent"
        _svc_description_ = "Greyline endpoint monitoring + remote actions agent. Runs as LocalSystem."

        def __init__(self, args):
            super().__init__(args)
            self.stop_event = win32event.CreateEvent(None, 0, 0, None)
            socket.setdefaulttimeout(60)
            self._agent_thread = None
            self._stop_flag = threading.Event()

        def SvcStop(self):
            self.ReportServiceStatus(win32service.SERVICE_STOP_PENDING)
            self._stop_flag.set()
            win32event.SetEvent(self.stop_event)

        def SvcDoRun(self):
            servicemanager.LogMsg(
                servicemanager.EVENTLOG_INFORMATION_TYPE,
                servicemanager.PYS_SERVICE_STARTED,
                (self._svc_name_, ""),
            )
            # Import lazily so windows_service.py stays importable on non-Windows
            from agent import run_agent_loop
            self._agent_thread = threading.Thread(
                target=run_agent_loop, kwargs={"stop_flag": self._stop_flag}, daemon=True
            )
            self._agent_thread.start()
            # Tell the SCM we're up. Without this the service stays START_PENDING,
            # never reaches RUNNING, and the SCM kills it at the start timeout
            # (~30s, clean exit 0) — exactly the "starts then stops" symptom.
            self.ReportServiceStatus(win32service.SERVICE_RUNNING)
            # Block until SvcStop fires
            win32event.WaitForSingleObject(self.stop_event, win32event.INFINITE)

    def run_as_service():
        """Connect this process to the SCM and host GreylineService.

        Called when the frozen exe is launched by the Service Control Manager
        with no arguments. Without this, an SCM-started exe that just ran the
        agent loop in the foreground would never report SERVICE_RUNNING and the
        SCM would kill it after ~30s (error 1053).

        Returns False if we were NOT launched by the SCM (e.g. the exe was
        double-clicked) so the caller can fall back to a normal foreground run.
        """
        try:
            servicemanager.Initialize()
            servicemanager.PrepareToHostSingle(GreylineService)
            servicemanager.StartServiceCtrlDispatcher()
            return True
        except win32service.error as exc:
            # 1063 = the process could not connect to the service controller,
            # i.e. we weren't started by the SCM.
            if getattr(exc, "winerror", None) == 1063:
                return False
            raise

else:
    class GreylineService:  # type: ignore[no-redef]
        """Placeholder so imports work on non-Windows. Never instantiated."""
        _svc_name_ = "GreylineAgent"
        _svc_display_name_ = "Greyline Endpoint Agent"

        def SvcDoRun(self):  # pragma: no cover
            raise RuntimeError("Windows-only")

    def run_as_service():  # pragma: no cover
        raise RuntimeError("Windows-only")

        def SvcStop(self):  # pragma: no cover
            raise RuntimeError("Windows-only")


if __name__ == "__main__":
    main()
