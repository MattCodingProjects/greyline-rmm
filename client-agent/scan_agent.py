"""Agent-hosted scanning: subnet discovery, scope enforcement, and read-only
scan execution.

This module is the client-agent's gateway to the vendored `scan_engine`. It
never performs default-credential testing or software inventory collection
(`run_scoped_scan` always calls the engine with `software_inventory=False`
and `credentials=None`) -- the agent path is read-only network/port/service
recon, matching the server-side scope gate. `enforce_scope` mirrors that gate
locally so a compromised/misconfigured server response can never cause the
agent to scan outside its approved ranges.
"""
from __future__ import annotations

import base64
import datetime
import gzip
import ipaddress
import json
import logging
import socket as _socket

import scan_engine

logger = logging.getLogger(__name__)

# Adapter name/description substrings (case-insensitive) that mark a virtual,
# container, or otherwise non-physical network interface. Subnets behind
# these are never eligible for discovery/scanning.
_VIRTUAL_ADAPTER_MARKERS = (
    'loopback',
    'wsl',
    'hyper-v',
    'virtual',
    'docker',
    'vethernet',
    'bluetooth',
    'vmware',
    'vbox',
    # Linux/container virtual interfaces (I1): the Windows friendly-name markers
    # above miss these because psutil gives only the short kernel name on Linux.
    'veth',      # veth0… container veth pairs ('vethernet' above won't match 'veth0')
    'virbr',     # libvirt bridges ('virtual' won't substring-match 'virbr0')
    'br-',       # docker/user bridges (br-<id>)
    'vnet',      # libvirt guest taps
    'tun',       # tun0… VPN/tunnel
    'tap',       # tap0… bridged tap
    'tailscale',
    'zerotier',
)


def _is_virtual_adapter(name: str, desc: str = '') -> bool:
    haystack = f'{name} {desc}'.lower()
    return any(marker in haystack for marker in _VIRTUAL_ADAPTER_MARKERS)


def _default_if_addrs():
    try:
        import psutil
        return psutil.net_if_addrs()
    except ImportError:
        return None


def discover_subnets(_if_addrs=None) -> list:
    """Enumerate reachable IPv4 /24 subnets from physical network adapters.

    Returns a list of {cidr, ifaceName, ifaceDesc, ipCount} dicts, one per
    physical adapter carrying an IPv4 address. Loopback (127.x), link-local
    (169.254.x), and virtual/container adapters (matched by name substring;
    see `_VIRTUAL_ADAPTER_MARKERS`) are filtered out.

    `_if_addrs` allows injecting a fake adapter map (psutil.net_if_addrs()
    shape: {iface_name: [snicaddr, ...]}) for testing. Defaults to the real
    psutil enumeration when available.
    """
    if_addrs = _if_addrs if _if_addrs is not None else _default_if_addrs()
    if not if_addrs:
        return []

    subnets = []
    for iface_name, addrs in if_addrs.items():
        if _is_virtual_adapter(iface_name):
            continue
        for addr in addrs:
            family = getattr(addr, 'family', None)
            if family != _socket.AF_INET and family != 2:  # 2 == AF_INET on all platforms
                continue
            ip = getattr(addr, 'address', None)
            if not ip:
                continue
            if ip.startswith('127.') or ip.startswith('169.254.'):
                continue
            netmask = getattr(addr, 'netmask', None) or '255.255.255.0'
            try:
                iface = ipaddress.ip_interface(f'{ip}/{netmask}')
                network = iface.network
            except ValueError:
                continue
            prefixlen = network.prefixlen
            ip_count = 2 ** (32 - prefixlen)
            subnets.append({
                'cidr': str(network),
                'ifaceName': iface_name,
                'ifaceDesc': iface_name,
                'ipCount': ip_count,
            })
    return subnets


# RFC1918 private LAN space — the client-side scope floor (M15). A scan target
# must fall entirely within one of these regardless of what the server approved.
_PRIVATE_SCAN_FLOOR = (
    ipaddress.ip_network('10.0.0.0/8'),
    ipaddress.ip_network('172.16.0.0/12'),
    ipaddress.ip_network('192.168.0.0/16'),
)


def enforce_scope(target: str, approved_ranges) -> "str | None":
    """Return `target` unchanged iff it falls within (or equals) one of the
    caller-approved CIDR ranges; otherwise return None (refuse).

    Containment requires BOTH: the target's network is a subnet-or-equal of
    an approved network, AND the target's prefix length is >= the approved
    prefix length. This second check is what stops a broader target (e.g. a
    /16 request) from being accepted just because it happens to overlap an
    approved /24 -- scope can only ever be narrowed by the caller, never
    widened.
    """
    if not target or not approved_ranges:
        return None
    try:
        target_net = ipaddress.ip_network(target, strict=False)
    except ValueError:
        return None

    # Independent client-side floor (M15): regardless of what the server
    # approved, refuse any target outside RFC1918 private LAN space. This is a
    # floor the server cannot override — a server bug or compromise that pushed a
    # public or third-party CIDR (e.g. '0.0.0.0/0') can never make this agent
    # scan the internet or a third party. (ipaddress.is_private is intentionally
    # NOT used: it also treats TEST-NET/benchmark ranges as private.)
    if target_net.version != 4 or not any(target_net.subnet_of(net) for net in _PRIVATE_SCAN_FLOOR):
        return None

    for approved in approved_ranges:
        try:
            approved_net = ipaddress.ip_network(approved, strict=False)
        except ValueError:
            continue
        if target_net.version != approved_net.version:
            continue
        if target_net.prefixlen < approved_net.prefixlen:
            # target is broader than what was approved -- refuse.
            continue
        if target_net == approved_net or target_net.subnet_of(approved_net):
            return target
    return None


_INTENSITY_OPTIONS = {
    'light': {'fast': True, 'deep': False},
    'standard': {'fast': False, 'deep': True},
}


def run_scoped_scan(target: str, profile: dict, client_id: str, client_name: str) -> dict:
    """Enforce scope, then run a read-only recon scan against `target` via
    the vendored scan_engine. NEVER raises -- any failure (out-of-scope,
    engine exception, anything) comes back as an error-status dict so the
    caller (the scan loop thread) can safely report it without crashing.

    Read-only guarantee: this path always calls scan_engine.run_scan with
    software_inventory=False and credentials=None -- the agent never
    performs default-credential probing or intrusive software inventory.
    """
    try:
        approved_ranges = (profile or {}).get('approvedRanges') or []
        scoped_target = enforce_scope(target, approved_ranges)
        if scoped_target is None:
            return {
                'status': 'error',
                'detail': 'target out of approved scope',
                'target': target,
            }

        intensity = (profile or {}).get('intensity', 'light')
        options = _INTENSITY_OPTIONS.get(intensity, _INTENSITY_OPTIONS['light'])

        admin = scan_engine.is_admin()

        client_info = scan_engine.ClientInfo(
            company_name=client_name or client_id or 'Unknown',
            contact_name='',
            contact_email='',
            site_location='',
            headcount=0,
            audit_date=datetime.datetime.now().isoformat(),
            auditor='greyline-agent',
        )

        payload = scan_engine.run_scan(
            client_info,
            scoped_target,
            admin=admin,
            fast=options['fast'],
            deep=options['deep'],
            software_inventory=False,
            credentials=None,
            check_default_creds=False,
        )
        return {'status': 'ok', 'payload': payload, 'target': scoped_target}
    except Exception as exc:  # noqa: BLE001 - agent path must never raise
        logger.exception('run_scoped_scan failed for target=%s', target)
        return {'status': 'error', 'detail': str(exc), 'target': target}


def build_scan_result(payload: dict, scan_id: str = None) -> list[dict]:
    """Encode a scan result payload into gzip+base64 chunks for server transmission.

    Returns a list of {seq, total, gz} dicts that the server's reassemble() will
    decode by sorting by seq, joining gz strings, base64-decoding, gunzipping,
    and JSON-parsing.

    scan_id is accepted for caller context but not embedded in chunks (server keys
    by clientId from socket context, not by scanId).
    """
    # Step 1: JSON dump the payload
    raw = json.dumps(payload)

    # Step 2: Gzip compress to bytes
    gz_bytes = gzip.compress(raw.encode('utf-8'))

    # Step 3: Base64 encode the entire gzip as a single string
    b64_str = base64.b64encode(gz_bytes).decode('ascii')

    # Step 4: Split into chunks of max 700,000 characters
    CHUNK_B64_SIZE = 700_000
    num_chunks = (len(b64_str) + CHUNK_B64_SIZE - 1) // CHUNK_B64_SIZE

    # Step 5: Emit chunks with seq, total, gz
    chunks = []
    for i in range(num_chunks):
        start = i * CHUNK_B64_SIZE
        end = start + CHUNK_B64_SIZE
        chunk_b64 = b64_str[start:end]
        chunks.append({
            'seq': i,
            'total': num_chunks,
            'gz': chunk_b64,
        })

    return chunks
