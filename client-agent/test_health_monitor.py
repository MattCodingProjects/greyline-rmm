from unittest.mock import patch, MagicMock
import health_monitor as hm


def _patched_psutil():
    # Mock every psutil call collect() makes so no real sampling/sleep occurs.
    vm = MagicMock(); vm.percent = 40.0
    du = MagicMock(); du.percent = 55.0; du.free = 10 * 1024 ** 3
    sm = MagicMock(); sm.percent = 5.0
    return vm, du, sm


def test_collect_uses_nonblocking_cpu_percent():
    captured = {}

    def fake_cpu(interval=None):
        captured['interval'] = interval
        return 12.5

    vm, du, sm = _patched_psutil()
    with patch.object(hm.psutil, 'cpu_percent', side_effect=fake_cpu), \
         patch.object(hm.psutil, 'virtual_memory', return_value=vm), \
         patch.object(hm.psutil, 'disk_usage', return_value=du), \
         patch.object(hm.psutil, 'boot_time', return_value=0), \
         patch.object(hm.psutil, 'cpu_count', return_value=8), \
         patch.object(hm.psutil, 'swap_memory', return_value=sm):
        out = hm.collect()

    assert captured['interval'] is None          # non-blocking, NOT interval=1
    assert out['cpu'] == 12.5
    assert out['ram'] == 40.0


def test_prime_calls_cpu_percent_once_nonblocking():
    with patch.object(hm.psutil, 'cpu_percent') as m:
        hm.prime()
    m.assert_called_once_with(interval=None)
