import distress
from distress import Sample


def _s(load_ratio=None, cpu=0.0, ram=0.0, swap=0.0, n=4, top=None):
    return Sample(cpu_count=n, load_ratio=load_ratio, cpu_percent=cpu,
                  ram_percent=ram, swap_percent=swap, top_proc=top)


def test_busy_cpu_not_contended():
    # 100% CPU but load == cores (ratio 1.0): a deliberate render -> healthy
    v = distress.evaluate(_s(load_ratio=1.0, cpu=100.0))
    assert v.cpu_contended is False


def test_high_load_ratio_is_contended():
    assert distress.evaluate(_s(load_ratio=2.5)).cpu_contended is True
    assert distress.evaluate(_s(load_ratio=1.9)).cpu_contended is False  # boundary


def test_cpu_fallback_when_no_loadavg():
    assert distress.evaluate(_s(load_ratio=None, cpu=95.0)).cpu_contended is True
    assert distress.evaluate(_s(load_ratio=None, cpu=70.0)).cpu_contended is False


def test_ram_high_but_no_swap_not_pressured():
    assert distress.evaluate(_s(ram=95.0, swap=0.0)).mem_pressured is False


def test_ram_high_with_swap_is_pressured():
    assert distress.evaluate(_s(ram=92.0, swap=40.0)).mem_pressured is True


def test_swap_high_but_ram_low_not_pressured():
    assert distress.evaluate(_s(ram=70.0, swap=50.0)).mem_pressured is False


def test_thresholds_overridable():
    t = {'loadRatio': 5.0, 'cpuFallbackPercent': 90.0, 'ramPercent': 90.0, 'swapPercent': 25.0, 'sustainMinutes': 5.0}
    assert distress.evaluate(_s(load_ratio=3.0), t).cpu_contended is False


def test_normalize_proc_cpu():
    assert distress._normalize_proc_cpu(200.0, 4) == 50.0
    assert distress._normalize_proc_cpu(800.0, 4) == 100.0   # capped
    assert distress._normalize_proc_cpu(50.0, 0) == 50.0     # no div by zero


# --- exact boundary guards (>= not >) ---

def test_evaluate_load_ratio_exact_boundary():
    assert distress.evaluate(_s(load_ratio=2.0)).cpu_contended is True


def test_evaluate_cpu_fallback_exact_boundary():
    assert distress.evaluate(_s(load_ratio=None, cpu=90.0)).cpu_contended is True


# --- probe() tests ---

from unittest.mock import patch, MagicMock


def test_probe_builds_sample_on_unix():
    with patch.object(distress, '_IS_WINDOWS', False), \
         patch.object(distress.psutil, 'cpu_count', return_value=8), \
         patch.object(distress.os, 'getloadavg', return_value=(16.0, 8.0, 4.0), create=True), \
         patch.object(distress.psutil, 'cpu_percent', return_value=50.0), \
         patch.object(distress.psutil, 'virtual_memory', return_value=MagicMock(percent=91.0)), \
         patch.object(distress.psutil, 'swap_memory', return_value=MagicMock(percent=30.0)), \
         patch.object(distress, '_top_proc', return_value=('chrome', 412, 18.0)):
        s = distress.probe()
    assert s.cpu_count == 8
    assert s.cpu_percent == 50.0
    assert s.load_ratio == 2.0          # 16 / 8
    assert s.ram_percent == 91.0 and s.swap_percent == 30.0
    assert s.top_proc is None           # top_proc deferred to alert-time in scan()


def test_probe_loadavg_failure_yields_none_ratio():
    with patch.object(distress, '_IS_WINDOWS', False), \
         patch.object(distress.psutil, 'cpu_count', return_value=8), \
         patch.object(distress.os, 'getloadavg', side_effect=OSError('nope'), create=True), \
         patch.object(distress.psutil, 'cpu_percent', return_value=20.0), \
         patch.object(distress.psutil, 'virtual_memory', return_value=MagicMock(percent=10.0)), \
         patch.object(distress.psutil, 'swap_memory', return_value=MagicMock(percent=0.0)), \
         patch.object(distress, '_top_proc', return_value=None):
        s = distress.probe()
    assert s.load_ratio is None


def test_probe_zero_cpu_count_no_crash():
    with patch.object(distress, '_IS_WINDOWS', False), \
         patch.object(distress.psutil, 'cpu_count', return_value=0), \
         patch.object(distress.psutil, 'cpu_percent', return_value=0.0), \
         patch.object(distress.psutil, 'virtual_memory', return_value=MagicMock(percent=0.0)), \
         patch.object(distress.psutil, 'swap_memory', return_value=MagicMock(percent=0.0)), \
         patch.object(distress, '_top_proc', return_value=None):
        s = distress.probe()
    assert s.load_ratio is None and s.cpu_count == 0


# --- scan() tests ---

def _setup_scan():
    distress._reset_state()


CONTENDED = Sample(cpu_count=8, load_ratio=3.0, cpu_percent=99.0, ram_percent=10.0, swap_percent=0.0, top_proc=('x', 1, 90.0))
CALM = Sample(cpu_count=8, load_ratio=0.5, cpu_percent=5.0, ram_percent=10.0, swap_percent=0.0, top_proc=None)


def test_scan_no_alert_before_sustained():
    _setup_scan()
    with patch.object(distress, 'probe', return_value=CONTENDED):
        assert distress.scan(now=1000.0) == []          # first bad scan
        assert distress.scan(now=1100.0) == []          # +100s, < 300s


def test_scan_alerts_after_sustained_then_only_once():
    _setup_scan()
    with patch.object(distress, 'probe', return_value=CONTENDED):
        distress.scan(now=1000.0)
        alerts = distress.scan(now=1000.0 + 5 * 60)      # >= sustain window
        assert len(alerts) == 1
        assert alerts[0]['type'] == 'Device Under Sustained Resource Pressure'
        assert alerts[0]['severity'] == 'WARNING'
        # fires once, not every scan
        assert distress.scan(now=1000.0 + 6 * 60) == []


def test_scan_recovery_resets_timer():
    _setup_scan()
    with patch.object(distress, 'probe', return_value=CONTENDED):
        distress.scan(now=1000.0)
    with patch.object(distress, 'probe', return_value=CALM):
        assert distress.scan(now=1100.0) == []           # recovered -> timer reset
    with patch.object(distress, 'probe', return_value=CONTENDED):
        assert distress.scan(now=1200.0) == []           # bad again, but clock restarts
        assert distress.scan(now=1200.0 + 4 * 60) == []   # 240s < 300s sustain: clock restarted, not yet
