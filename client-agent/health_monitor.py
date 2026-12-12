import os
import sys
import psutil
import time

_DISK_PATH = 'C:\\' if sys.platform == 'win32' else '/'


def prime():
    """Seed the non-blocking CPU sampler so the first collect() returns a real
    delta instead of 0.0. Call once before the health loop starts."""
    psutil.cpu_percent(interval=None)


def collect():
    """Collect current system health metrics and return as a dict."""
    cpu = psutil.cpu_percent(interval=None)
    mem = psutil.virtual_memory()
    disk = psutil.disk_usage(_DISK_PATH)
    uptime = int(time.time() - psutil.boot_time())

    try:
        n = psutil.cpu_count() or 0
        load_ratio = (os.getloadavg()[0] / n) if (n and hasattr(os, 'getloadavg')) else None
    except Exception:
        load_ratio = None
    try:
        swap_percent = psutil.swap_memory().percent
    except Exception:
        swap_percent = None

    return {
        'cpu': round(cpu, 1),
        'ram': round(mem.percent, 1),
        'disk': round(disk.percent, 1),
        'uptime': uptime,
        'loadRatio': round(load_ratio, 2) if load_ratio is not None else None,
        'swapPercent': swap_percent,
    }
