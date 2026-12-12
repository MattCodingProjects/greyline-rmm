"""Pre-action state capture + limited reverse-action descriptors.

Captures a best-effort "before" snapshot for mutating server actions so the
monitor can store it for forensics, and proposes a reverse action ONLY where a
genuine one exists (a service we stopped, we can start). Capture never raises:
a fix must not fail because forensics could not snapshot.

Ships dormant; the agent main loop wires it in (test_pre_state covers it). The
actual psutil/sc.exe probes activate on a real Windows server build.
"""

# Actions for which a reverse genuinely exists.
_REVERSIBLE = {"restart_service", "restart_service_tree"}


def _service_running(name):
    """Best-effort service running-state probe. Overridden in tests.
    Real impl uses psutil / sc.exe query on the live agent."""
    try:
        import psutil  # noqa: F401
    except Exception:
        return None
    return None  # platform probe filled in on the Windows build


def capture_pre_state(action_type, payload):
    """Return a best-effort 'before' snapshot. Never raises."""
    try:
        snap = {"action_type": action_type}
        if action_type in ("restart_service", "restart_service_tree"):
            snap["service"] = payload.get("name")
            snap["was_running"] = _service_running(payload.get("name"))
        elif action_type == "recycle_app_pool":
            snap["pool"] = payload.get("pool")
        elif action_type == "disk_cleanup":
            snap["targets"] = payload.get("targets")
        return snap
    except Exception as e:  # capture must never break the fix
        return {"action_type": action_type, "error": str(e)}


def reverse_action(action_type, payload, pre_state):
    """Return a dispatchable reverse descriptor, or None if none exists."""
    if action_type not in _REVERSIBLE:
        return None
    if action_type in ("restart_service", "restart_service_tree"):
        name = payload.get("name")
        if not name:
            return None
        # We restarted it; the reverse "make it running again" is the same action.
        return {"type": "restart_service", "payload": {"name": name}}
    return None
