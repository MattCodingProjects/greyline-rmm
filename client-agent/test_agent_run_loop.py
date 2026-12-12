"""Regression test for the Windows-service startup self-stop bug.

When the agent runs *as* the installed service, main() must NOT call
_self_register() — converge_and_install_service() would `sc stop GreylineAgent`
the very service it's executing inside, making SvcDoRun return and the process
exit (exit 0) before it ever connects to the server.
"""
import threading
import agent


def test_run_agent_loop_service_path_skips_self_register(monkeypatch):
    called = {}
    done = threading.Event()

    def fake_main(self_register=True):
        called["self_register"] = self_register
        done.set()

    monkeypatch.setattr(agent, "main", fake_main)

    stop = threading.Event()
    stop.set()  # already set → run_agent_loop's poll loop returns immediately
    agent.run_agent_loop(stop_flag=stop)

    assert done.wait(2), "main() was never invoked from run_agent_loop"
    assert called["self_register"] is False


def test_run_agent_loop_foreground_path_self_registers(monkeypatch):
    """No stop_flag (foreground / macOS launchd) → main() runs with self_register
    left at its default (True), so auto-start registration still happens."""
    called = {}

    def fake_main(self_register=True):
        called["self_register"] = self_register

    monkeypatch.setattr(agent, "main", fake_main)
    agent.run_agent_loop(stop_flag=None)
    assert called["self_register"] is True
