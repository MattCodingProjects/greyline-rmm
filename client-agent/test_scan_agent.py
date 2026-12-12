import pytest

import scan_agent


# ---------------------------------------------------------------------------
# discover_subnets
# ---------------------------------------------------------------------------

class _FakeAddr:
    def __init__(self, family, address, netmask=None):
        self.family = family
        self.address = address
        self.netmask = netmask


def _fake_if_addrs():
    """Simulate psutil.net_if_addrs() output: a real physical adapter, a
    WSL virtual adapter, loopback, and a link-local-only adapter."""
    import socket
    return {
        'Ethernet': [
            _FakeAddr(socket.AF_INET, '192.168.120.2', '255.255.255.0'),
        ],
        'vEthernet (WSL)': [
            _FakeAddr(socket.AF_INET, '172.23.16.1', '255.255.240.0'),
        ],
        'Loopback Pseudo-Interface 1': [
            _FakeAddr(socket.AF_INET, '127.0.0.1', '255.0.0.0'),
        ],
        'Ethernet 2': [
            _FakeAddr(socket.AF_INET, '169.254.1.5', '255.255.0.0'),
        ],
    }


def test_discover_subnets_filters_virtual_and_loopback_and_link_local():
    subnets = scan_agent.discover_subnets(_if_addrs=_fake_if_addrs())
    assert len(subnets) == 1
    entry = subnets[0]
    assert entry['cidr'] == '192.168.120.0/24'
    assert entry['ifaceName'] == 'Ethernet'
    assert entry['ipCount'] == 256


def test_discover_subnets_returns_empty_list_when_only_virtual():
    fake = {
        'vEthernet (WSL)': [
            _FakeAddr(__import__('socket').AF_INET, '172.23.16.1', '255.255.240.0'),
        ],
    }
    subnets = scan_agent.discover_subnets(_if_addrs=fake)
    assert subnets == []


# ---------------------------------------------------------------------------
# enforce_scope
# ---------------------------------------------------------------------------

def test_enforce_scope_refuses_out_of_scope():
    result = scan_agent.enforce_scope('10.0.0.0/24', ['192.168.120.0/24'])
    assert result is None


def test_enforce_scope_accepts_in_scope_equal():
    result = scan_agent.enforce_scope('192.168.120.0/24', ['192.168.120.0/24'])
    assert result == '192.168.120.0/24'


def test_enforce_scope_accepts_host_within_approved_range():
    result = scan_agent.enforce_scope('192.168.120.55/32', ['192.168.120.0/24'])
    assert result == '192.168.120.55/32'


def test_enforce_scope_refuses_broader_superset_target():
    # A /16 target against an approved /24 must be refused even though the
    # /16 numerically contains the /24 -- scope must never be widened.
    result = scan_agent.enforce_scope('192.168.0.0/16', ['192.168.120.0/24'])
    assert result is None


def test_enforce_scope_refuses_invalid_target():
    result = scan_agent.enforce_scope('not-an-ip', ['192.168.120.0/24'])
    assert result is None


def test_enforce_scope_refuses_public_target_even_if_approved():
    # M15: independent client-side floor — a public/third-party CIDR is refused
    # no matter what the server approved (server bug/compromise cannot aim the
    # agent at the internet).
    assert scan_agent.enforce_scope('8.8.8.0/24', ['8.8.8.0/24']) is None
    assert scan_agent.enforce_scope('0.0.0.0/0', ['0.0.0.0/0']) is None
    assert scan_agent.enforce_scope('203.0.113.10/32', ['0.0.0.0/0']) is None
    # a private target within an approved private range is still allowed
    assert scan_agent.enforce_scope('192.168.120.5/32', ['192.168.120.0/24']) == '192.168.120.5/32'


def test_discover_subnets_filters_linux_virtual_interfaces():
    # I1: veth/virbr/br-/vnet/tun/tap are virtual and must not be announced.
    import socket
    fake = {
        'eth0': [_FakeAddr(socket.AF_INET, '192.168.5.10', '255.255.255.0')],
        'veth0': [_FakeAddr(socket.AF_INET, '10.42.0.1', '255.255.255.0')],
        'virbr0': [_FakeAddr(socket.AF_INET, '192.168.122.1', '255.255.255.0')],
        'br-1a2b3c': [_FakeAddr(socket.AF_INET, '172.18.0.1', '255.255.0.0')],
        'docker0': [_FakeAddr(socket.AF_INET, '172.17.0.1', '255.255.0.0')],
    }
    subnets = scan_agent.discover_subnets(_if_addrs=fake)
    assert len(subnets) == 1
    assert subnets[0]['ifaceName'] == 'eth0'


def test_enforce_scope_no_approved_ranges():
    result = scan_agent.enforce_scope('192.168.120.5/32', [])
    assert result is None


# ---------------------------------------------------------------------------
# run_scoped_scan
# ---------------------------------------------------------------------------

def _profile(intensity='light', approved=None):
    return {
        'enabled': True,
        'approvedRanges': approved if approved is not None else ['192.168.120.0/24'],
        'schedule': {'cadence': 'off', 'hour': 2},
        'intensity': intensity,
    }


def test_run_scoped_scan_out_of_scope_never_calls_scan_engine(monkeypatch):
    called = {'n': 0}

    def spy(*a, **k):
        called['n'] += 1
        return {}

    monkeypatch.setattr(scan_agent.scan_engine, 'run_scan', spy)
    result = scan_agent.run_scoped_scan(
        '10.0.0.0/24', _profile(), 'client-1', 'Acme Co'
    )
    assert result['status'] == 'error'
    assert 'scope' in result['detail'].lower()
    assert result['target'] == '10.0.0.0/24'
    assert called['n'] == 0


def test_run_scoped_scan_in_scope_returns_ok_payload(monkeypatch):
    fake_payload = {
        'client': {}, 'devices': [], 'flags': [], 'summary': {}, 'scan_metadata': {},
    }
    captured = {}

    def fake_run_scan(client, target, **kwargs):
        captured['target'] = target
        captured['kwargs'] = kwargs
        return fake_payload

    monkeypatch.setattr(scan_agent.scan_engine, 'run_scan', fake_run_scan)
    monkeypatch.setattr(scan_agent.scan_engine, 'is_admin', lambda: False)

    result = scan_agent.run_scoped_scan(
        '192.168.120.55/32', _profile(intensity='light'), 'client-1', 'Acme Co'
    )
    assert result == {'status': 'ok', 'payload': fake_payload, 'target': '192.168.120.55/32'}
    # light intensity => fast=True, deep=False
    assert captured['kwargs']['fast'] is True
    assert captured['kwargs']['deep'] is False
    # never software inventory / creds / default-cred probing from the agent path
    assert captured['kwargs'].get('software_inventory') is False
    assert captured['kwargs'].get('credentials') in (None,)
    assert captured['kwargs'].get('check_default_creds') is False


def test_run_scoped_scan_standard_intensity_maps_fast_false_deep_true(monkeypatch):
    fake_payload = {'client': {}, 'devices': [], 'flags': [], 'summary': {}, 'scan_metadata': {}}
    captured = {}

    def fake_run_scan(client, target, **kwargs):
        captured['kwargs'] = kwargs
        return fake_payload

    monkeypatch.setattr(scan_agent.scan_engine, 'run_scan', fake_run_scan)
    monkeypatch.setattr(scan_agent.scan_engine, 'is_admin', lambda: True)

    result = scan_agent.run_scoped_scan(
        '192.168.120.55/32', _profile(intensity='standard'), 'client-1', 'Acme Co'
    )
    assert result['status'] == 'ok'
    assert captured['kwargs']['fast'] is False
    assert captured['kwargs']['deep'] is True


def test_run_scoped_scan_never_raises_on_exception(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError('nmap exploded')

    monkeypatch.setattr(scan_agent.scan_engine, 'run_scan', boom)
    monkeypatch.setattr(scan_agent.scan_engine, 'is_admin', lambda: False)

    result = scan_agent.run_scoped_scan(
        '192.168.120.55/32', _profile(), 'client-1', 'Acme Co'
    )
    assert result['status'] == 'error'
    assert 'nmap exploded' in result['detail']
    assert result['target'] == '192.168.120.55/32'


# ---------------------------------------------------------------------------
# build_scan_result
# ---------------------------------------------------------------------------

def test_build_scan_result_roundtrips_like_the_server():
    import gzip as _gzip, base64 as _base64, json as _json
    payload = {
        "client": {"company_name": "T"},
        "devices": [{"ip": "1.2.3.4"}] * 50,
        "flags": [],
        "summary": {"risk_level": "LOW"},
        "scan_metadata": {"tool_version": "1.0.0"}
    }
    chunks = scan_agent.build_scan_result(payload)
    # every chunk is server-valid shape
    total = chunks[0]["total"]
    for i, c in enumerate(chunks):
        assert c["seq"] == i and c["total"] == total and isinstance(c["gz"], str)
    # server-side decode: sort by seq, join gz, b64decode, gunzip, json.parse
    ordered = sorted(chunks, key=lambda c: c["seq"])
    b64 = "".join(c["gz"] for c in ordered)
    got = _json.loads(_gzip.decompress(_base64.b64decode(b64)))
    assert got == payload


def test_build_scan_result_small_payload_single_chunk():
    chunks = scan_agent.build_scan_result({"a": 1})
    assert len(chunks) == 1 and chunks[0]["seq"] == 0 and chunks[0]["total"] == 1


def test_build_scan_result_large_payload_multiple_chunks():
    # Create payload large enough that base64 exceeds 700k chars after gzip.
    # Use UUID-like strings (many unique values don't compress as well).
    import uuid
    big = {
        "devices": [
            {
                "ip": f"10.0.{i // 256}.{i % 256}",
                "mac": str(uuid.uuid4()),
                "hostname": f"host-{uuid.uuid4()}",
                "services": [
                    {"name": f"svc-{j}", "port": 1000 + j, "status": "running", "details": str(uuid.uuid4())}
                    for j in range(100)
                ],
            }
            for i in range(30000)
        ]
    }
    chunks = scan_agent.build_scan_result(big)
    assert len(chunks) >= 2, f"expected >=2 chunks, got {len(chunks)}"
    # still round-trips
    import gzip as _g, base64 as _b, json as _j
    got = _j.loads(_g.decompress(_b.b64decode("".join(c["gz"] for c in sorted(chunks, key=lambda c: c["seq"])))))
    assert got == big
