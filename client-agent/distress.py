"""Device distress detection — contention-based, precision-first.

Detects when a device is genuinely struggling (work piling up faster than it can
be served) vs merely busy. Alerts on CONTENTION (run-queue / memory pressure),
never on raw usage, and only when sustained — so a busy-but-healthy machine
(e.g. a video export) never alerts. See docs/superpowers/specs/2026-06-23-device-distress-detection-design.md."""
import logging
import os
import sys
import time
from dataclasses import dataclass
from typing import Optional

import psutil

_IS_WINDOWS = sys.platform == 'win32'

logger = logging.getLogger(__name__)

_thresholds = {
    'loadRatio': 2.0,
    'cpuFallbackPercent': 90.0,
    'ramPercent': 90.0,
    'swapPercent': 25.0,
    'sustainMinutes': 5.0,
}

_KEY_MAP = {
    'distressLoadRatio': 'loadRatio',
    'distressCpuFallbackPercent': 'cpuFallbackPercent',
    'distressRamPercent': 'ramPercent',
    'distressSwapPercent': 'swapPercent',
    'distressSustainMinutes': 'sustainMinutes',
}


def update_thresholds(t: dict) -> None:
    for server_key, local_key in _KEY_MAP.items():
        if server_key in t:
            try:
                _thresholds[local_key] = float(t[server_key])
            except (TypeError, ValueError):
                logger.warning('distress: ignoring invalid threshold %s=%r', server_key, t.get(server_key))


@dataclass(frozen=True)
class Sample:
    cpu_count: int
    load_ratio: Optional[float]
    cpu_percent: float
    ram_percent: float
    swap_percent: float
    top_proc: Optional[tuple]  # (name, pid, machine_cpu_pct)


@dataclass(frozen=True)
class Verdict:
    cpu_contended: bool
    mem_pressured: bool
    reasons: tuple
    evidence: dict


def _normalize_proc_cpu(raw_cpu: float, n_cpu) -> float:
    """psutil per-process cpu_percent is per-core (0..N*100); normalize to a
    whole-machine share (0..100), capped."""
    raw = raw_cpu or 0.0
    if n_cpu and n_cpu >= 1:
        raw = raw / n_cpu
    return min(100.0, raw)


def _windows_proc_queue() -> Optional[float]:
    """Windows Processor Queue Length via WMI perf counters; None if unavailable."""
    try:
        import wmi  # type: ignore
        c = wmi.WMI()
        rows = c.Win32_PerfFormattedData_PerfOS_System()
        return float(rows[0].ProcessorQueueLength) if rows else None
    except Exception:
        return None


def _load_ratio(n_cpu: int) -> Optional[float]:
    """Load ratio = queue-depth / logical-cpu-count. None on any failure or n_cpu < 1."""
    if not n_cpu or n_cpu < 1:
        return None
    try:
        raw = _windows_proc_queue() if _IS_WINDOWS else os.getloadavg()[0]
        return None if raw is None else raw / n_cpu
    except Exception:
        return None


def _top_proc(n_cpu: int) -> Optional[tuple]:
    """Highest CPU process as a (name, pid, machine_cpu_pct) tuple — evidence only.

    Calls process_iter twice: a prime pass (discards results) then a 0.5 s sleep
    so psutil accumulates a sensible interval, then a measurement pass."""
    try:
        list(psutil.process_iter(['pid', 'name', 'cpu_percent']))
        time.sleep(0.5)
        best = None
        for p in psutil.process_iter(['pid', 'name', 'cpu_percent']):
            try:
                cpu = _normalize_proc_cpu(p.info.get('cpu_percent') or 0.0, n_cpu)
                if best is None or cpu > best[2]:
                    best = (p.info.get('name') or '?', p.info.get('pid'), round(cpu, 1))
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue
        return best
    except Exception:
        return None


def probe() -> Sample:
    """Collect a single contention sample.  Never raises — each field is best-effort."""
    try:
        n_cpu = psutil.cpu_count() or 0
    except Exception:
        n_cpu = 0
    try:
        cpu_percent = psutil.cpu_percent(interval=0.3)
    except Exception:
        cpu_percent = 0.0
    try:
        ram_percent = psutil.virtual_memory().percent
    except Exception:
        ram_percent = 0.0
    try:
        swap_percent = psutil.swap_memory().percent
    except Exception:
        swap_percent = 0.0
    return Sample(
        cpu_count=n_cpu,
        load_ratio=_load_ratio(n_cpu),
        cpu_percent=cpu_percent,
        ram_percent=ram_percent,
        swap_percent=swap_percent,
        top_proc=None,
    )


def evaluate(sample: Sample, thresholds: Optional[dict] = None) -> Verdict:
    t = thresholds or _thresholds
    reasons = []
    if sample.load_ratio is not None:
        cpu_bad = sample.load_ratio >= t['loadRatio']
    else:
        cpu_bad = sample.cpu_percent >= t['cpuFallbackPercent']
    if cpu_bad:
        reasons.append('cpu')
    mem_bad = sample.ram_percent >= t['ramPercent'] and sample.swap_percent >= t['swapPercent']
    if mem_bad:
        reasons.append('mem')
    evidence = {
        'loadRatio': sample.load_ratio,
        'cpuPercent': sample.cpu_percent,
        'ramPercent': sample.ram_percent,
        'swapPercent': sample.swap_percent,
        'topProc': sample.top_proc,
    }
    return Verdict(cpu_bad, mem_bad, tuple(reasons), evidence)


# --- sustained scan state ---

_first_bad: dict = {}   # resource -> first time seen bad (epoch seconds)
_active = False         # whether a distress alert is currently outstanding


def _reset_state() -> None:
    global _active
    _first_bad.clear()
    _active = False


def _build_alert(reasons: list, evidence: dict) -> dict:
    parts = []
    if 'cpu' in reasons:
        lr = evidence.get('loadRatio')
        parts.append(
            f"CPU run-queue {lr:.1f}x cores" if lr is not None
            else f"CPU {evidence.get('cpuPercent', 0):.0f}% sustained"
        )
    if 'mem' in reasons:
        parts.append(
            f"memory {evidence.get('ramPercent', 0):.0f}%"
            f" with {evidence.get('swapPercent', 0):.0f}% swap"
        )
    tp = evidence.get('topProc')
    top = f" — top: {tp[0]} (PID {tp[1]}) {tp[2]}% machine" if tp else ""
    return {
        'severity': 'WARNING',
        'type': 'Device Under Sustained Resource Pressure',
        'detail': f"Sustained resource pressure: {'; '.join(parts)}{top}",
        'category': 'device',
    }


def scan(now: float) -> list:
    """Probe + evaluate + sustained-duration gate.  Returns at most one alert
    dict on the transition into distress; returns [] while already distressed
    or while below the sustain window; resets on recovery."""
    global _active
    sample = probe()
    verdict = evaluate(sample)
    sustain_s = _thresholds['sustainMinutes'] * 60.0

    bad = {'cpu': verdict.cpu_contended, 'mem': verdict.mem_pressured}
    distressed = []
    for res, is_bad in bad.items():
        if is_bad:
            _first_bad.setdefault(res, now)
            if now - _first_bad[res] >= sustain_s:
                distressed.append(res)
        else:
            _first_bad.pop(res, None)

    if distressed:
        if not _active:
            _active = True
            evidence = dict(verdict.evidence)
            evidence['topProc'] = _top_proc(sample.cpu_count)
            return [_build_alert(distressed, evidence)]
    else:
        _active = False
    return []
