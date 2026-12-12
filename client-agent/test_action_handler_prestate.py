"""Verify the LIVE dispatch path (action_handler.execute) attaches pre_state.

Task 11 fix: _HANDLERS for the 5 server actions now route through
server_actions.handle() via functools.partial, so pre_state + reverse_action
are attached on the real path — not just when calling server_actions.handle()
directly.

All tests monkeypatch the underlying handler inside server_actions._ALL_HANDLERS
so no OS-level commands are issued (cross-platform safe).
"""
import sys
from unittest.mock import MagicMock
import pytest

# Stub psutil before any action_handler import so the module loads cleanly.
sys.modules.setdefault('psutil', MagicMock())

import action_handler
import server_actions


def _stub_ok():
    """Well-formed _ok-shaped result dict without touching the OS."""
    return {"status": "success", "stdout": "ok", "stderr": "", "exitCode": 0}


# ---------------------------------------------------------------------------
# iisreset — irreversible: pre_state present, reverse_action None
# ---------------------------------------------------------------------------

def test_execute_iisreset_attaches_pre_state(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, 'iisreset', lambda p: _stub_ok())
    result = action_handler.execute({'type': 'iisreset', 'payload': {}})
    assert 'pre_state' in result


def test_execute_iisreset_reverse_action_is_none(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, 'iisreset', lambda p: _stub_ok())
    result = action_handler.execute({'type': 'iisreset', 'payload': {}})
    assert result.get('reverse_action') is None


# ---------------------------------------------------------------------------
# restart_service_tree — reversible: reverse_action must be a descriptor
# ---------------------------------------------------------------------------

def test_execute_restart_service_tree_attaches_pre_state(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, 'restart_service_tree',
                        lambda p: _stub_ok())
    result = action_handler.execute({'type': 'restart_service_tree',
                                     'payload': {'name': 'MySvc'}})
    assert 'pre_state' in result


def test_execute_restart_service_tree_reverse_action_descriptor(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, 'restart_service_tree',
                        lambda p: _stub_ok())
    result = action_handler.execute({'type': 'restart_service_tree',
                                     'payload': {'name': 'MySvc'}})
    ra = result.get('reverse_action')
    assert ra is not None
    assert ra.get('type') == 'restart_service'
    assert ra.get('payload', {}).get('name') == 'MySvc'


# ---------------------------------------------------------------------------
# server_diagnostics — read-only: pre_state must NOT be added
# ---------------------------------------------------------------------------

def test_execute_server_diagnostics_has_no_pre_state(monkeypatch):
    monkeypatch.setitem(server_actions._ALL_HANDLERS, 'server_diagnostics',
                        lambda p: _stub_ok())
    result = action_handler.execute({'type': 'server_diagnostics', 'payload': {}})
    assert 'pre_state' not in result
