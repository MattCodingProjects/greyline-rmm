import os

import pytest

_HERE = os.path.dirname(os.path.abspath(__file__))
_SCAN_ENGINE_PATH = os.path.join(_HERE, 'scan_engine.py')


def _read_scan_engine_text():
    with open(_SCAN_ENGINE_PATH, 'r', encoding='utf-8') as f:
        return f.read()


def test_vendored_file_exists():
    assert os.path.isfile(_SCAN_ENGINE_PATH)


def test_header_present_in_first_lines():
    with open(_SCAN_ENGINE_PATH, 'r', encoding='utf-8') as f:
        head_lines = [next(f) for _ in range(10)]
    head = ''.join(head_lines)
    assert 'VENDORED from the audit repo' in head
    assert 'scan_engine.py' in head
    assert 'd3f3249' in head


def test_contains_run_scan_functions():
    text = _read_scan_engine_text()
    assert 'def run_scan(' in text
    assert 'def run_scan_result(' in text


def test_no_rich_imports_or_console_print():
    text = _read_scan_engine_text()
    assert 'import rich' not in text
    assert 'from rich' not in text
    assert 'console.print' not in text


def test_guarded_real_import():
    nmap = pytest.importorskip("nmap")
    import scan_engine
    assert hasattr(scan_engine, 'run_scan')


def test_scan_single_host_fails_toward_unreachable_on_generic_error():
    # L9: a host that raises a non-PortScannerError mid-scan must be reported as
    # NOT reachable, not silently as reachable-and-clean.
    pytest.importorskip("nmap")
    import scan_engine

    class _RaisingNm:
        def scan(self, hosts=None, arguments=None):
            raise KeyError('malformed nmap XML')

    dev = scan_engine.scan_single_host('192.168.1.5', _RaisingNm(), admin_mode=False, fast=True)
    assert dev.is_reachable is False
    assert 'not fully assessed' in dev.scan_notes
