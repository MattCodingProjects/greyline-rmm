"""F7: backup cadence must survive an agent restart.

backup_loop slept 10s after process start and then backed up immediately,
then slept BACKUP_INTERVAL. The interval was measured from PROCESS START,
not from the last successful backup, and backupProfile.schedule was never
consulted. So a device that restarts often backs up on every start.

Measured live on 2026-07-28: restarting the agent produced a fresh backup
17 seconds before a simulated attack, silently creating the clean snapshot
that the golden-safety test existed to prove absent.

The decision is a pure function so it is testable without running the loop.
"""
import json
import backup_agent as ba


# --- pure due-calculation ------------------------------------------------

def test_due_when_there_is_no_recorded_backup():
    assert ba.backup_due(now=1000.0, last_success=None, interval=86400) is True


def test_not_due_immediately_after_a_successful_backup():
    # The exact F7 regression: agent restarts 17s after a successful backup.
    assert ba.backup_due(now=1017.0, last_success=1000.0, interval=86400) is False


def test_due_once_the_interval_has_elapsed():
    assert ba.backup_due(now=1000.0 + 86400, last_success=1000.0, interval=86400) is True


def test_due_when_the_recorded_time_is_in_the_future():
    # Clock moved backwards / bad stamp: never wait forever, just back up.
    assert ba.backup_due(now=1000.0, last_success=999999.0, interval=86400) is True


def test_due_when_the_recorded_time_is_unusable():
    for bogus in ('nope', float('nan'), float('inf'), -1):
        assert ba.backup_due(now=1000.0, last_success=bogus, interval=86400) is True


def test_interval_of_zero_or_less_always_runs():
    assert ba.backup_due(now=1000.0, last_success=999.0, interval=0) is True


# --- persistence ---------------------------------------------------------

def test_records_and_reads_back_the_last_success(tmp_path, monkeypatch):
    p = tmp_path / '.backup_last_success.json'
    monkeypatch.setattr(ba, '_LAST_SUCCESS_PATH', str(p))
    ba.record_backup_success(1234.5)
    assert ba.load_last_backup_success() == 1234.5


def test_missing_state_file_reads_as_none(tmp_path, monkeypatch):
    monkeypatch.setattr(ba, '_LAST_SUCCESS_PATH', str(tmp_path / 'nope.json'))
    assert ba.load_last_backup_success() is None


def test_corrupt_state_file_reads_as_none_rather_than_raising(tmp_path, monkeypatch):
    p = tmp_path / '.backup_last_success.json'
    p.write_text('{not json')
    monkeypatch.setattr(ba, '_LAST_SUCCESS_PATH', str(p))
    assert ba.load_last_backup_success() is None


def test_state_file_without_the_key_reads_as_none(tmp_path, monkeypatch):
    p = tmp_path / '.backup_last_success.json'
    p.write_text(json.dumps({'something': 'else'}))
    monkeypatch.setattr(ba, '_LAST_SUCCESS_PATH', str(p))
    assert ba.load_last_backup_success() is None


def test_recording_failure_never_raises(tmp_path, monkeypatch):
    # An unwritable state path must not take the backup loop down.
    monkeypatch.setattr(ba, '_LAST_SUCCESS_PATH', str(tmp_path / 'no-such-dir' / 'x' / 's.json'))
    ba.record_backup_success(1.0)  # must not raise


def test_a_restart_after_a_recent_success_is_not_due(tmp_path, monkeypatch):
    """End-to-end of the F7 scenario across a simulated restart."""
    p = tmp_path / '.backup_last_success.json'
    monkeypatch.setattr(ba, '_LAST_SUCCESS_PATH', str(p))
    ba.record_backup_success(1000.0)
    # "restart": fresh read of persisted state, 17s later
    assert ba.backup_due(now=1017.0, last_success=ba.load_last_backup_success(),
                         interval=86400) is False


# --- wait computation used to shorten a not-due sleep --------------------

def test_seconds_until_due_is_zero_when_due():
    assert ba.seconds_until_due(now=1000.0, last_success=None, interval=86400) == 0.0
    assert ba.seconds_until_due(now=1000.0 + 86400, last_success=1000.0, interval=86400) == 0.0


def test_seconds_until_due_returns_the_remainder_after_a_restart():
    # Restart 17s into a 24h cycle: wait out the remaining 86383s, not a
    # fresh full interval (which would push the next backup a cycle away).
    assert ba.seconds_until_due(now=1017.0, last_success=1000.0, interval=86400) == 86383.0


def test_seconds_until_due_never_negative():
    assert ba.seconds_until_due(now=1e9, last_success=1000.0, interval=86400) == 0.0
