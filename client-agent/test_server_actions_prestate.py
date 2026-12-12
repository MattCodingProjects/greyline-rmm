"""Task 11: verify mutating server-action results carry pre_state + reverse_action.

TDD: write-test-first per brief.  The handler under test is server_actions.handle()
which wraps each mutating action with pre-state capture before executing.
read-only server_diagnostics is excluded from the pre-state wiring.
"""
import pytest
import server_actions


# ---------------------------------------------------------------------------
# helpers – stub the underlying OS commands so tests run cross-platform
# ---------------------------------------------------------------------------

# NOTE: handle() dispatches through the _ALL_HANDLERS dict, which is built at
# import time and captures the original function objects. Patching the module
# ATTRIBUTE (monkeypatch.setattr(server_actions, "disk_cleanup", ...)) therefore
# does nothing -- every test here used to call the real implementation. Patch the
# dispatch table entry instead.


def _stub_ok():
    """Return a well-formed _ok-shaped dict without hitting the OS."""
    return {"status": "success", "stdout": "ok", "stderr": "", "exitCode": 0}


# ---------------------------------------------------------------------------
# iisreset – irreversible; reverse_action must be None
# ---------------------------------------------------------------------------

def test_iisreset_result_includes_pre_state(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, "iisreset", lambda payload: _stub_ok())
    result = server_actions.handle("iisreset", {})
    assert "pre_state" in result


def test_iisreset_reverse_action_is_none(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, "iisreset", lambda payload: _stub_ok())
    result = server_actions.handle("iisreset", {})
    assert result.get("reverse_action") is None


# ---------------------------------------------------------------------------
# disk_cleanup – irreversible (can't un-delete temp files)
# ---------------------------------------------------------------------------

def test_disk_cleanup_result_includes_pre_state(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, "disk_cleanup", lambda payload: _stub_ok())
    result = server_actions.handle("disk_cleanup", {"targets": ["temp"]})
    assert "pre_state" in result


def test_disk_cleanup_reverse_action_is_none(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, "disk_cleanup", lambda payload: _stub_ok())
    result = server_actions.handle("disk_cleanup", {"targets": ["temp"]})
    assert result.get("reverse_action") is None


# ---------------------------------------------------------------------------
# recycle_app_pool – irreversible
# ---------------------------------------------------------------------------

def test_recycle_app_pool_result_includes_pre_state(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, "recycle_app_pool", lambda payload: _stub_ok())
    result = server_actions.handle("recycle_app_pool", {"pool": "DefaultAppPool"})
    assert "pre_state" in result


def test_recycle_app_pool_reverse_action_is_none(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, "recycle_app_pool", lambda payload: _stub_ok())
    result = server_actions.handle("recycle_app_pool", {"pool": "DefaultAppPool"})
    assert result.get("reverse_action") is None


# ---------------------------------------------------------------------------
# restart_service_tree – REVERSIBLE; reverse_action must be a descriptor dict
# ---------------------------------------------------------------------------

def test_restart_service_tree_result_includes_pre_state(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, "restart_service_tree", lambda payload: _stub_ok())
    result = server_actions.handle("restart_service_tree", {"name": "MySvc"})
    assert "pre_state" in result


def test_restart_service_tree_reverse_action_is_descriptor(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, "restart_service_tree", lambda payload: _stub_ok())
    result = server_actions.handle("restart_service_tree", {"name": "MySvc"})
    ra = result.get("reverse_action")
    assert ra is not None
    assert ra.get("type") == "restart_service"
    assert ra.get("payload", {}).get("name") == "MySvc"


# ---------------------------------------------------------------------------
# pre_state snapshot contains action_type
# ---------------------------------------------------------------------------

def test_pre_state_snapshot_contains_action_type(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, "iisreset", lambda payload: _stub_ok())
    result = server_actions.handle("iisreset", {})
    assert result["pre_state"].get("action_type") == "iisreset"


# ---------------------------------------------------------------------------
# handle() with an unknown action type returns an error (no crash)
# ---------------------------------------------------------------------------

def test_handle_unknown_action_returns_error():
    result = server_actions.handle("no_such_action", {})
    assert result.get("status") == "error"


# ---------------------------------------------------------------------------
# server_diagnostics is NOT mutating – handle() must not add pre_state to it
# ---------------------------------------------------------------------------

def test_server_diagnostics_has_no_pre_state(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, "server_diagnostics",
                        lambda payload: _stub_ok())
    result = server_actions.handle("server_diagnostics", {"report": "disk"})
    assert "pre_state" not in result
