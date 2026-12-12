import pre_state


def test_capture_returns_dict_and_never_raises(monkeypatch):
    # unknown type -> empty/benign snapshot, no exception
    snap = pre_state.capture_pre_state("iisreset", {})
    assert isinstance(snap, dict)


def test_reverse_for_restart_service_when_running(monkeypatch):
    monkeypatch.setattr(pre_state, "_service_running", lambda name: True)
    snap = pre_state.capture_pre_state("restart_service", {"name": "spooler"})
    rev = pre_state.reverse_action("restart_service", {"name": "spooler"}, snap)
    assert rev == {"type": "restart_service", "payload": {"name": "spooler"}}


def test_no_reverse_for_irreversible_actions():
    assert pre_state.reverse_action("iisreset", {}, {}) is None
    assert pre_state.reverse_action("disk_cleanup", {"targets": ["temp"]}, {}) is None


def test_capture_failure_is_recorded_not_raised(monkeypatch):
    def boom(_name):
        raise OSError("nope")

    monkeypatch.setattr(pre_state, "_service_running", boom)
    snap = pre_state.capture_pre_state("restart_service", {"name": "spooler"})
    assert "error" in snap
