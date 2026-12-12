# VENDORED from the audit repo `scan_engine.py` @ commit d3f3249.
# DO NOT edit here directly — change the audit-repo source and re-vendor.
# Re-sync point: audit repo branch `agent-scanning-engine`.
#!/usr/bin/env python3
"""
Greyline Group — Pure headless scan engine
===========================================
Extracted from audit.py. This module contains ONLY the scan / analysis
engine: discovery, per-host scanning, active probing, software inventory,
and security analysis. It has NO presentation layer, NO prompts, NO file
I/O, and NEVER calls sys.exit. It must be importable without `rich`
installed (agent-hosted scanning bundles it without rich).

Callers (CLI, agent, vendored copies) drive the engine via `run_scan(...)`
or by composing the individual phase functions directly.
"""

import datetime
import os
import platform
import re
import socket
import subprocess
import time
from dataclasses import asdict, dataclass, field
from typing import List, Optional, Tuple

# ── Dependency checks ──────────────────────────────────────────────────────────
# Narrowed to python-nmap only — the engine must not require (or import) rich.
# Never calls sys.exit: raises so the caller decides how to surface it.

def _check_deps():
    try:
        import nmap  # noqa: F401
    except ImportError:
        raise ImportError(
            "Missing required package: python-nmap. Run: pip install python-nmap"
        )

_check_deps()

import nmap

# Optional Windows-only modules
_WINREG_AVAILABLE = False
if platform.system() == "Windows":
    try:
        import winreg  # type: ignore
        _WINREG_AVAILABLE = True
    except ImportError:
        pass

# ── Constants ──────────────────────────────────────────────────────────────────

VERSION = "1.0.0"

# (summary key, client-readable label) for the "Findings by Category" report
# section; order = display order. expiring_cert_count is intentionally excluded
# (it is a subset of tls_findings_count).
FINDING_CATEGORIES = [
    ("eol_os_count",        "End-of-life operating systems"),
    ("exposed_db_count",    "Exposed database ports"),
    ("cve_findings_count",  "Known CVEs (version-matched)"),
    ("tls_findings_count",  "TLS / certificate issues"),
    ("exposed_share_count", "Anonymous SMB shares"),
    ("default_cred_count",  "Default / weak credentials"),
]

# Ports always scanned regardless of --fast
CORE_PORTS = "21,22,23,25,53,80,110,139,143,389,443,445,3306,3389,5432,5900,5985,8080,8443,9100,1433,1521,4444,8888"

# Extended port set for normal scans
FULL_PORTS  = CORE_PORTS + ",8000,8001,8444,9090,10000,49152,49153"

# Ports that carry automatic flags (port → (label, severity, recommendation))
RISKY_PORTS: dict[int, tuple[str, str, str]] = {
    21:    ("FTP",         "WARNING",  "Replace FTP with SFTP/FTPS. Verify no anonymous access."),
    23:    ("Telnet",      "CRITICAL", "Disable Telnet immediately. Replace with SSH."),
    3389:  ("RDP",         "CRITICAL", "Restrict RDP to VPN-only or disable. Enable Network Level Auth (NLA)."),
    445:   ("SMB",         "CRITICAL", "Disable SMBv1. Block 445 at perimeter. Enforce SMB signing."),
    139:   ("NetBIOS-SSN", "WARNING",  "Disable NetBIOS over TCP/IP if not required. Block at perimeter."),
    5900:  ("VNC",         "CRITICAL", "Restrict VNC access. Set strong password or disable."),
    4444:  ("Suspicious",  "CRITICAL", "Port 4444 is associated with Metasploit listeners. Investigate immediately."),
}

# Software name fragments → (category, severity)
RISKY_SOFTWARE: dict[str, tuple[str, str]] = {
    "anydesk":            ("Remote Access",         "WARNING"),
    "teamviewer":         ("Remote Access",         "WARNING"),
    "ultravnc":           ("Remote Access",         "WARNING"),
    "tightvnc":           ("Remote Access",         "WARNING"),
    "realvnc":            ("Remote Access",         "WARNING"),
    "logmein":            ("Remote Access",         "WARNING"),
    "gotomypc":           ("Remote Access",         "WARNING"),
    "ammyy admin":        ("Remote Access",         "WARNING"),
    "remote utilities":   ("Remote Access",         "WARNING"),
    "utorrent":           ("P2P / Torrenting",      "CRITICAL"),
    "bittorrent":         ("P2P / Torrenting",      "CRITICAL"),
    "qbittorrent":        ("P2P / Torrenting",      "CRITICAL"),
    "vuze":               ("P2P / Torrenting",      "CRITICAL"),
    "limewire":           ("P2P / Torrenting",      "CRITICAL"),
    "frostwire":          ("P2P / Torrenting",      "CRITICAL"),
    "kmsauto":            ("License Bypass / Crack","CRITICAL"),
    "kmspico":            ("License Bypass / Crack","CRITICAL"),
    "reloader activator": ("License Bypass / Crack","CRITICAL"),
    "windows loader":     ("License Bypass / Crack","CRITICAL"),
    "cain & abel":        ("Offensive Security",    "CRITICAL"),
    "ophcrack":           ("Password Cracking",     "CRITICAL"),
    "nicehash":           ("Crypto Mining",         "CRITICAL"),
    "xmrig":              ("Crypto Mining",         "CRITICAL"),
    "phoenixminer":       ("Crypto Mining",         "CRITICAL"),
    "tor browser":        ("Anonymisation Tool",    "WARNING"),
    "i2p":                ("Anonymisation Tool",    "WARNING"),
}

# Patterns that indicate a machine was never properly renamed
_DEFAULT_HOSTNAME_RE = [
    re.compile(r"^desktop-[a-z0-9]{7,8}$", re.I),
    re.compile(r"^laptop-[a-z0-9]{7,8}$",  re.I),
    re.compile(r"^msedgewin10$",             re.I),
    re.compile(r"^win-[a-z0-9]+$",          re.I),
    re.compile(r"^user-pc$",                 re.I),
    re.compile(r"^owner$",                   re.I),
]

# ── Passive detection tables ───────────────────────────────────────────────────

# (compiled pattern, severity, label). Order matters: a more-specific rule must
# precede the broader rule it would otherwise also match (e.g. "8.1" before "8",
# "Server 2012 R2" before "Server 2012").
# EOL status reviewed 2026-07; revisit as releases age out of vendor support.
# (pattern, severity, label, confusable_with)
#
# `confusable_with` names a SUPPORTED OS that remote fingerprinting cannot
# reliably be distinguished from. When set, the finding is reported as
# unconfirmed (WARNING, hedged wording) instead of asserting end-of-life:
# nmap's OS guess is not strong enough evidence to tell a client to replace
# a machine. Leave it None for rules where the fingerprint is unambiguous.
EOL_OS_RULES = [
    (re.compile(r"windows xp", re.I),                "CRITICAL", "Windows XP", None),
    (re.compile(r"windows vista", re.I),             "CRITICAL", "Windows Vista", None),
    (re.compile(r"windows 7\b", re.I),               "CRITICAL", "Windows 7", None),
    (re.compile(r"windows 8(\.1)?\b", re.I),         "CRITICAL", "Windows 8/8.1", None),
    # Windows 10 and 11 share a TCP/IP stack and are routinely indistinguishable
    # remotely; an nmap older than 7.90 has no Win11 fingerprints at all, so
    # EVERY Windows 11 host matches this rule. Win10 is EOL (Oct 2025), Win11 is
    # supported — so this can only ever be a "go and check" finding.
    (re.compile(r"windows 10\b", re.I),              "CRITICAL", "Windows 10", "Windows 11"),
    (re.compile(r"server 2003", re.I),               "CRITICAL", "Windows Server 2003", None),
    (re.compile(r"server 2008", re.I),               "CRITICAL", "Windows Server 2008", None),
    (re.compile(r"server 2012 r2", re.I),            "CRITICAL", "Windows Server 2012 R2", None),  # EOL Oct 2023
    (re.compile(r"server 2012", re.I),               "CRITICAL", "Windows Server 2012", None),
    (re.compile(r"centos (6|7)\b", re.I),            "CRITICAL", "CentOS 6/7", None),
    (re.compile(r"centos 8\b", re.I),                "CRITICAL", "CentOS 8", None),  # EOL Dec 2021
    (re.compile(r"ubuntu 1[0-6]\.04", re.I),         "CRITICAL", "Ubuntu 16.04 or older", None),
    (re.compile(r"ubuntu 18\.04", re.I),             "CRITICAL", "Ubuntu 18.04", None),  # EOL 2023
    (re.compile(r"ubuntu 20\.04", re.I),             "WARNING",  "Ubuntu 20.04", None),  # EOL Apr 2025
    (re.compile(r"os x 10\.(1[0-3]|[0-9])\b", re.I), "CRITICAL", "macOS 10.13 or older", None),
]

# port -> (service label, severity, recommendation)
DATABASE_PORTS = {
    6379:  ("Redis",         "CRITICAL", "Redis is unauthenticated by default. Bind to localhost, require a password, and never expose it on the LAN."),
    27017: ("MongoDB",       "CRITICAL", "Restrict MongoDB to the app tier and enable authentication. Do not expose it on the LAN."),
    11211: ("Memcached",     "CRITICAL", "Memcached has no auth and is a known DDoS amplifier. Bind to localhost only."),
    9200:  ("Elasticsearch", "CRITICAL", "Elasticsearch is unauthenticated by default. Restrict access and enable security."),
    3306:  ("MySQL",         "WARNING",  "Database should not be reachable on the LAN. Restrict to the application tier via firewall."),
    1433:  ("MSSQL",         "WARNING",  "Database should not be reachable on the LAN. Restrict to the application tier via firewall."),
    5432:  ("PostgreSQL",    "WARNING",  "Database should not be reachable on the LAN. Restrict to the application tier via firewall."),
    1521:  ("Oracle",        "WARNING",  "Database should not be reachable on the LAN. Restrict to the application tier via firewall."),
}

# port -> (service label, severity, recommendation)
INSECURE_SERVICE_PORTS = {
    512: ("rexec",            "CRITICAL", "Legacy r-service with cleartext authentication. Disable it; use SSH."),
    513: ("rlogin",           "CRITICAL", "Legacy r-service with cleartext authentication. Disable it; use SSH."),
    514: ("rsh",              "CRITICAL", "Legacy r-service with cleartext authentication. Disable it; use SSH."),
    161: ("SNMP",             "WARNING",  "SNMP v1/v2c leaks data via community strings. Restrict access or move to SNMPv3."),
    389: ("LDAP (cleartext)", "WARNING",  "Cleartext LDAP exposes directory credentials. Require LDAPS / StartTLS."),
    69:  ("TFTP",             "WARNING",  "TFTP has no authentication or encryption. Disable if not required."),
    110: ("POP3",             "WARNING",  "Cleartext mail retrieval. Require POP3S / STARTTLS."),
    143: ("IMAP",             "WARNING",  "Cleartext mail retrieval. Require IMAPS / STARTTLS."),
    80:  ("HTTP",             "INFO",     "Plain HTTP observed. Ensure sensitive apps redirect to HTTPS."),
    25:  ("SMTP",             "INFO",     "Plain SMTP observed. Ensure STARTTLS is enforced for mail."),
}

# (service-name substring, minimum-safe (major, minor)). Conservative: only a
# confident version parse strictly below the floor is flagged.
OUTDATED_VERSION_RULES = [
    ("openssh", (8, 0)),
    ("apache",  (2, 4)),
    # NB: no bare "httpd" rule — it false-positives on embedded web servers
    # (e.g. a Brother printer's "Debut embedded httpd 1.30") that version
    # independently of Apache. Real Apache banners contain "apache" (nmap -sV
    # reports "Apache httpd 2.4.x"), so the "apache" rule already covers it.
    ("nginx",   (1, 18)),
    ("openssl", (1, 1)),
]

_VERSION_RE = re.compile(r"(\d+)\.(\d+)")


# ── CVE lookup (offline, curated) ──────────────────────────────────────────────────────

def _parse_ver(s: str) -> tuple:
    """Numeric version tuple from a string: '2.4.52' -> (2,4,52),
    'OpenSSH 8.9p1' -> (8,9,1), '' -> (). Non-numeric suffixes are dropped,
    so letter-suffix boundaries (e.g. 1.0.1f) cannot be represented."""
    return tuple(int(n) for n in re.findall(r"\d+", s)[:4])


def _version_in_range(v: tuple, introduced: tuple, fixed: tuple) -> bool:
    """True when introduced <= v < fixed (half-open), comparing zero-padded
    tuples. Empty v is never in range. introduced=() means no lower bound;
    fixed=() means no upper bound."""
    if not v:
        return False

    def _pad(a, b):
        n = max(len(a), len(b))
        return a + (0,) * (n - len(a)), b + (0,) * (n - len(b))

    if introduced:
        va, ia = _pad(v, introduced)
        if va < ia:
            return False
    if fixed:
        vf, ff = _pad(v, fixed)
        if vf >= ff:
            return False
    return True


@dataclass
class CveRule:
    product:        str     # lowercased substring to find in the banner / software name
    cve_id:         str
    severity:       str     # "CRITICAL" | "WARNING"
    cvss:           float
    introduced:     tuple   # inclusive lower bound; () = no lower bound
    fixed:          tuple   # exclusive upper bound; () = no upper bound
    title:          str
    recommendation: str


# Curated, offline. Only CVEs with a single numeric version range are included
# (multi-branch or letter-suffix fixes cannot be represented without false
# positives — see the CVE-lookup spec). Extend as needed.
CVE_RULES = [
    CveRule("httpd", "CVE-2021-42013", "CRITICAL", 9.8,
            introduced=(2, 4, 49), fixed=(2, 4, 51),
            title="path traversal to RCE",
            recommendation="Upgrade Apache httpd to 2.4.51 or later."),
    CveRule("vsftpd", "CVE-2011-2523", "CRITICAL", 10.0,
            introduced=(2, 3, 4), fixed=(2, 3, 5),
            title="backdoored vsftpd 2.3.4 build",
            recommendation="Replace this vsftpd build immediately; 2.3.4 ships a remote backdoor."),
    CveRule("openssh", "CVE-2018-15473", "WARNING", 5.3,
            introduced=(), fixed=(7, 7),
            title="username enumeration",
            recommendation="Upgrade OpenSSH to 7.7 or later."),
    CveRule("exim", "CVE-2019-10149", "CRITICAL", 9.8,
            introduced=(), fixed=(4, 92),
            title="\"Return of the WIZard\" RCE",
            recommendation="Upgrade Exim to 4.92 or later."),
]


# ── TLS / certificate probing ─────────────────────────────────────────────────────

# Ports that commonly speak TLS. The probe targets the intersection of this set
# with a host's open ports, plus any open port whose service name looks like TLS.
TLS_CANDIDATE_PORTS = {443, 465, 636, 989, 990, 993, 995, 5061, 8443, 8444}
_TLS_SERVICE_RE = re.compile(r"ssl|https|tls", re.I)

# A certificate within this many days of expiry is flagged WARNING.
_CERT_EXPIRY_WARN_DAYS = 30


# ── Data structures ────────────────────────────────────────────────────────────

@dataclass
class ClientInfo:
    company_name:  str
    contact_name:  str
    contact_email: str
    site_location: str
    headcount:     int
    audit_date:    str = field(default_factory=lambda: datetime.datetime.now().isoformat())
    auditor:       str = "Greyline Group"


@dataclass
class Flag:
    severity:       str   # INFO | WARNING | CRITICAL
    category:       str   # SECURITY | COMPLIANCE | INVENTORY | CONFIGURATION
    device_ip:      str
    message:        str
    recommendation: str = ""


@dataclass
class PortInfo:
    port:     int
    protocol: str
    state:    str
    service:  str
    version:  str = ""


@dataclass
class SoftwareEntry:
    name:          str
    version:       str = "unknown"
    publisher:     str = "unknown"
    flagged:       bool = False
    flag_reason:   str = ""
    flag_severity: str = ""


@dataclass
class Device:
    ip:           str
    hostname:     str  = "unknown"
    mac:          str  = "unknown"
    vendor:       str  = "unknown"
    os_guess:     str  = "unknown"
    device_type:  str  = "unknown"
    open_ports:   List[dict] = field(default_factory=list)
    flags:        List[str]  = field(default_factory=list)   # flag messages (strings)
    software:     List[dict] = field(default_factory=list)
    is_reachable: bool = True
    scan_notes:   str  = ""
    risk_score:   int  = 0
    tls:          dict = field(default_factory=dict)   # {port: {cert, protocols, weakest_cipher}}
    smb_shares:   list = field(default_factory=list)  # [{name, type, anonymous_access, comment}]
    default_creds: list = field(default_factory=list)  # [{service, port, detail}]


@dataclass
class AuditResult:
    client:        ClientInfo
    devices:       List[Device]
    flags:         List[Flag]
    summary:       dict
    scan_metadata: dict


# ── Utility helpers ────────────────────────────────────────────────────────────

def get_local_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


def infer_subnet(ip: str) -> str:
    """Return a /24 subnet from the local IP (good enough for most office LANs)."""
    parts = ip.split(".")
    return f"{parts[0]}.{parts[1]}.{parts[2]}.0/24"


def reverse_lookup(ip: str) -> str:
    try:
        return socket.gethostbyaddr(ip)[0]
    except (socket.herror, socket.gaierror, OSError):
        return "unknown"


def is_default_hostname(hostname: str) -> bool:
    if not hostname or hostname == "unknown":
        return False
    return any(p.match(hostname) for p in _DEFAULT_HOSTNAME_RE)


def detect_device_type(ports: List[dict], os_guess: str, hostname: str) -> str:
    port_set = {p["port"] for p in ports}
    os_l  = (os_guess  or "").lower()
    host_l = (hostname or "").lower()

    if 9100 in port_set:
        return "Printer"
    if "windows" in os_l:
        return "Windows Server / RDP Host" if 3389 in port_set else "Windows Workstation"
    if "linux" in os_l:
        return "Linux Server" if (80 in port_set or 443 in port_set) else "Linux Device"
    if "ios" in os_l or "iphone" in os_l or "ipad" in os_l:
        return "Apple Mobile Device"
    if "macos" in os_l or "mac os" in os_l:
        return "macOS Device"
    for kw in ("router", "gateway", "firewall", "fw-", "fortigate", "pfsense"):
        if kw in host_l:
            return "Network Device (Router / Firewall)"
    for kw in ("switch", "sw-", "hp-sw"):
        if kw in host_l:
            return "Network Device (Switch)"
    for kw in ("nas", "synology", "qnap", "ds2", "ds4"):
        if kw in host_l:
            return "NAS / Storage"
    if 80 in port_set or 443 in port_set:
        return "Web-Enabled Device"
    return "Unknown"


def is_admin() -> bool:
    try:
        if platform.system() == "Windows":
            import ctypes
            return bool(ctypes.windll.shell32.IsUserAnAdmin())
        return os.geteuid() == 0
    except Exception:
        return False


def safe_filename(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_\-]", "_", name).strip("_")


# ── Phase 1 — Host discovery ───────────────────────────────────────────────────

def phase_host_discovery(subnet: str, nm: nmap.PortScanner, on_progress=None) -> List[str]:
    live_ips: List[str] = []
    try:
        nm.scan(hosts=subnet, arguments="-sn -T4 --host-timeout 8s")

        for host in nm.all_hosts():
            if nm[host].state() == "up":
                live_ips.append(host)

    except nmap.PortScannerError as e:
        if on_progress:
            on_progress("discovery", {"msg": f"nmap error during discovery: {e}"})
    except Exception as e:
        if on_progress:
            on_progress("discovery", {"msg": f"Host discovery failed: {e}"})

    return live_ips


# ── Phase 2 — Detailed per-host scan ──────────────────────────────────────────

def scan_single_host(ip: str, nm: nmap.PortScanner, admin_mode: bool, fast: bool) -> Device:
    device = Device(ip=ip)
    port_arg  = CORE_PORTS if fast else FULL_PORTS
    os_flag   = " -O" if admin_mode else ""
    scan_args = f"-sV -p {port_arg} -T4 --host-timeout 45s --version-intensity 4{os_flag}"

    try:
        nm.scan(hosts=ip, arguments=scan_args)

        if ip not in nm.all_hosts():
            device.is_reachable = False
            device.scan_notes   = "No response to detailed scan — may be filtered"
            return device

        h = nm[ip]

        # Hostname
        names = h.hostnames()
        device.hostname = (names[0].get("name") or "unknown") if names else "unknown"
        if device.hostname == "unknown":
            device.hostname = reverse_lookup(ip)

        # MAC + vendor
        addrs = h.get("addresses", {})
        device.mac    = addrs.get("mac", "unknown")
        vendor_map    = h.get("vendor", {})
        device.vendor = vendor_map.get(device.mac, "unknown")

        # OS fingerprint
        os_matches = h.get("osmatch", [])
        if os_matches:
            best          = os_matches[0]
            device.os_guess = f"{best['name']} ({best.get('accuracy','?')}%)"

        # Open ports
        for proto in h.all_protocols():
            for port in sorted(h[proto].keys()):
                pd = h[proto][port]
                if pd["state"] in ("open", "open|filtered"):
                    entry = PortInfo(
                        port     = port,
                        protocol = proto,
                        state    = pd["state"],
                        service  = pd.get("name", "unknown"),
                        version  = f"{pd.get('product','')} {pd.get('version','')}".strip(),
                    )
                    device.open_ports.append(asdict(entry))

        device.device_type = detect_device_type(device.open_ports, device.os_guess, device.hostname)

    except nmap.PortScannerError as e:
        device.is_reachable = False
        device.scan_notes   = f"nmap error: {e}"
    except Exception as e:
        # Fail toward "not assessed", not "reachable and clean" (L9): a host that
        # errored mid-scan must not be indistinguishable from a genuinely clean
        # host in the summary/flags that drive client reports.
        device.is_reachable = False
        device.scan_notes = f"Scan exception (host not fully assessed): {e}"

    return device


# ── Phase 2.5 — Active probing (NSE) ──────────────────────────────────────────

def run_nse(nm: "nmap.PortScanner", host: str, ports, scripts) -> dict:
    """Run NSE `scripts` against `ports` on `host`; return {port: {script: text}}.
    Impure (invokes nmap). Never raises — returns {} on any failure."""
    results: dict = {}
    ports = sorted(ports)
    if not ports:
        return results
    port_arg = ",".join(str(p) for p in ports)
    script_arg = ",".join(scripts)
    try:
        nm.scan(hosts=host,
                arguments=f"-Pn -p {port_arg} --script {script_arg} --host-timeout 60s")
        if host not in nm.all_hosts():
            return results
        h = nm[host]
        for proto in h.all_protocols():
            port_map = h[proto]
            for port in port_map.keys():
                scr = port_map[port].get("script")
                if scr:
                    results[port] = dict(scr)
    except Exception:
        return results
    return results


def run_host_nse(nm: "nmap.PortScanner", host: str, scripts) -> dict:
    """Run host-level NSE scripts against host; return {script_id: output_text}
    from the host script results. Impure (invokes nmap). Never raises — returns
    {} on any failure. Anonymous only: no credential script-args are passed."""
    results: dict = {}
    script_arg = ",".join(scripts)
    try:
        nm.scan(hosts=host,
                arguments=f"-p 445 --script {script_arg} --host-timeout 60s")
        if host not in nm.all_hosts():
            return results
        for entry in nm[host].get("hostscript", []) or []:
            sid = entry.get("id")
            if sid:
                results[sid] = entry.get("output", "")
    except Exception:
        return results
    return results


def _tls_candidate_ports(device: Device) -> set:
    """Open ports on the device likely to speak TLS."""
    ports = set()
    for p in device.open_ports:
        if p.get("state") != "open":
            continue
        service = p.get("service") or ""
        if p["port"] in TLS_CANDIDATE_PORTS or _TLS_SERVICE_RE.search(service):
            ports.add(p["port"])
    return ports


def probe_tls(device: Device, nm: "nmap.PortScanner") -> None:
    """Populate device.tls with parsed ssl-cert / ssl-enum-ciphers data."""
    raw = run_nse(nm, device.ip, _tls_candidate_ports(device),
                  ("ssl-cert", "ssl-enum-ciphers"))
    tls: dict = {}
    for port, scripts in raw.items():
        entry: dict = {}
        if scripts.get("ssl-cert"):
            entry["cert"] = _parse_ssl_cert(scripts["ssl-cert"])
        if scripts.get("ssl-enum-ciphers"):
            parsed = _parse_ssl_ciphers(scripts["ssl-enum-ciphers"])
            entry["protocols"] = parsed["protocols"]
            entry["weakest_cipher"] = parsed["weakest_cipher"]
        if entry:
            tls[port] = entry
    device.tls = tls


def probe_smb(device: Device, nm: "nmap.PortScanner") -> None:
    """Populate device.smb_shares from anonymous smb-enum-shares (no creds).
    Only probes hosts with port 445 open."""
    has_smb = any(p.get("state") == "open" and p.get("port") == 445
                  for p in device.open_ports)
    if not has_smb:
        return
    raw = run_host_nse(nm, device.ip, ("smb-enum-shares",))
    output = raw.get("smb-enum-shares", "")
    device.smb_shares = _parse_smb_shares(output) if output else []


_SMB_SHARE_HDR = re.compile(r"^\s*\\\\[^\\]+\\(.+?):\s*$")
_SMB_FIELD = re.compile(r"^\s*(Type|Comment|Anonymous access):\s*(.*)$")


def _parse_smb_shares(text: str) -> list:
    """Parse nmap smb-enum-shares output into a list of share dicts.
    Only the anonymous-access field is retained (Current user access ignored)."""
    shares: list = []
    current = None
    for line in text.splitlines():
        header = _SMB_SHARE_HDR.match(line)
        if header:
            current = {"name": header.group(1).strip(), "type": "",
                       "anonymous_access": "", "comment": ""}
            shares.append(current)
            continue
        if current is None:
            continue
        field = _SMB_FIELD.match(line)
        if field:
            key, val = field.group(1), field.group(2).strip()
            if key == "Type":
                current["type"] = val
            elif key == "Comment":
                current["comment"] = val
            elif key == "Anonymous access":
                current["anonymous_access"] = val
    return shares


def _parse_default_creds(script_id: str, output: str) -> list:
    """Detect a confirmed default/weak-credential finding in one NSE script's
    output. Returns detail strings for positives, [] otherwise. Confirmed-
    positive only — negative/error output must not produce a finding.

    v1 ships only detectors whose real (non-debug) nmap output is verified:
    mysql-empty-password and ftp-anon. ms-sql-empty-password and
    http-default-accounts are DEFERRED (their positive-output format was not
    confirmed against a live nmap run) and fall through to []."""
    text = (output or "").strip()
    if not text:
        return []
    low = text.lower()
    if script_id == "mysql-empty-password":
        return ["MySQL root account has an empty password"] if "empty password" in low else []
    if script_id == "ftp-anon":
        return ["Anonymous FTP login allowed"] if "anonymous ftp login allowed" in low else []
    return []


# (port, service label, NSE script). Zero-iteration default-credential checks
# on non-account services only. NO brute-force scripts by design. v1 ships only
# the two scripts whose real nmap output is verified (mysql-empty-password,
# ftp-anon); ms-sql-empty-password and http-default-accounts are DEFERRED until
# their output format is validated against a live nmap run.
_CRED_CHECKS = [
    (3306, "MySQL", "mysql-empty-password"),
    (21,   "FTP",   "ftp-anon"),
]


def probe_default_creds(device: Device, nm: "nmap.PortScanner") -> None:
    """Run zero-iteration default-credential NSE checks against the device's
    open non-account service ports; record confirmed findings in
    device.default_creds. Impure; relies on run_nse (which never raises)."""
    open_ports = {p["port"] for p in device.open_ports if p.get("state") == "open"}
    found: list = []
    for port, service, script in _CRED_CHECKS:
        if port not in open_ports:
            continue
        raw = run_nse(nm, device.ip, [port], (script,))
        output = raw.get(port, {}).get(script, "")
        for detail in _parse_default_creds(script, output):
            found.append({"service": service, "port": port, "detail": detail})
    device.default_creds = found


def phase_active_probe(devices: List[Device], nm: "nmap.PortScanner", on_progress=None) -> None:
    """Run active probing (TLS certificates, SMB shares) against reachable
    devices. Each probe is applicability-checked and guarded independently so
    one failure never aborts the scan."""
    for device in devices:
        if not device.is_reachable:
            continue
        tls_ports = _tls_candidate_ports(device)
        has_smb = any(p.get("state") == "open" and p.get("port") == 445
                      for p in device.open_ports)
        if not tls_ports and not has_smb:
            continue

        if on_progress:
            on_progress("probe", {"msg": f"Probing {device.ip} ..."})
        parts = []
        if tls_ports:
            try:
                probe_tls(device, nm)
                parts.append(f"{len(device.tls)} TLS")
            except Exception as e:
                device.scan_notes += f" | TLS probe failed: {e}"
                parts.append("TLS failed")
        if has_smb:
            try:
                probe_smb(device, nm)
                parts.append(f"{len(device.smb_shares)} share(s)")
            except Exception as e:
                device.scan_notes += f" | SMB probe failed: {e}"
                parts.append("SMB failed")
        if on_progress:
            on_progress("probe", {"msg": f"{device.ip}: {', '.join(parts)}" if parts else f"{device.ip}: none"})


# ── Phase 3 — Remote software inventory (Windows only) ────────────────────────


_UNINSTALL_KEYS = [
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
    r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
]


def _query_remote_registry(ip: str) -> Optional[List[SoftwareEntry]]:
    """
    Query the remote registry of a Windows host.
    Uses the currently-authenticated session (or one established via net use).
    Returns None if the connection fails.
    """
    if not _WINREG_AVAILABLE:
        return None

    software: List[SoftwareEntry] = []
    try:
        reg = winreg.ConnectRegistry(f"\\\\{ip}", winreg.HKEY_LOCAL_MACHINE)
        for key_path in _UNINSTALL_KEYS:
            try:
                key = winreg.OpenKey(reg, key_path)
            except OSError:
                continue
            idx = 0
            while True:
                try:
                    sub_name = winreg.EnumKey(key, idx)
                    idx += 1
                except OSError:
                    break
                try:
                    sub = winreg.OpenKey(key, sub_name)
                    name_val = winreg.QueryValueEx(sub, "DisplayName")[0].strip()
                    if not name_val:
                        continue
                    ver_val = ""
                    pub_val = ""
                    try:
                        ver_val = winreg.QueryValueEx(sub, "DisplayVersion")[0]
                    except OSError:
                        pass
                    try:
                        pub_val = winreg.QueryValueEx(sub, "Publisher")[0]
                    except OSError:
                        pass

                    entry = SoftwareEntry(name=name_val, version=ver_val, publisher=pub_val)
                    nl = name_val.lower()
                    for kw, (cat, sev) in RISKY_SOFTWARE.items():
                        if kw in nl:
                            entry.flagged       = True
                            entry.flag_reason   = cat
                            entry.flag_severity = sev
                            break
                    software.append(entry)
                except OSError:
                    continue

        return software

    except OSError:
        return None


def _net_use(ip: str, username: str, password: str) -> bool:
    """Establish an authenticated IPC$ session on Windows via net use.

    The password is fed to ``net use`` on stdin (via the ``*`` placeholder)
    rather than as a command-line argument, so it is never exposed in the
    machine's process listing during a scan.
    """
    try:
        result = subprocess.run(
            ["net", "use", f"\\\\{ip}\\IPC$", f"/user:{username}", "*"],
            input=password.encode(),
            capture_output=True, timeout=15,
        )
        return result.returncode == 0
    except Exception:
        return False


def _net_use_delete(ip: str):
    try:
        subprocess.run(
            ["net", "use", f"\\\\{ip}\\IPC$", "/delete", "/y"],
            capture_output=True, timeout=10,
        )
    except Exception:
        pass


def phase_software_inventory(
    devices: List[Device],
    credentials: Optional[Tuple[str, str]],
    on_progress=None,
) -> None:
    if not _WINREG_AVAILABLE:
        if on_progress:
            on_progress("probe", {"msg": "Software inventory skipped — winreg unavailable (not Windows)"})
        return

    for device in devices:
        if not device.is_reachable:
            continue

        # Only target likely Windows machines
        os_l   = (device.os_guess   or "").lower()
        type_l = (device.device_type or "").lower()
        if "windows" not in os_l and "windows" not in type_l:
            continue

        if on_progress:
            on_progress("probe", {"msg": f"Querying {device.ip} ({device.hostname}) ..."})

        used_net_use = False
        if credentials:
            username, password = credentials
            used_net_use = _net_use(device.ip, username, password)

        try:
            entries = _query_remote_registry(device.ip)
        finally:
            if used_net_use:
                _net_use_delete(device.ip)

        if entries is None:
            if on_progress:
                on_progress("probe", {"msg": "registry inaccessible — skipped"})
            device.scan_notes += " | Remote registry inaccessible"
            continue

        device.software = [asdict(e) for e in entries]
        flagged = sum(1 for e in entries if e.flagged)
        if on_progress:
            on_progress("probe", {
                "msg": f"{len(entries)} packages ({flagged} flagged)" if flagged
                       else f"{len(entries)} packages (none flagged)"
            })


# ── Phase 4 — Security analysis ───────────────────────────────────────────────

def _check_eol_os(device: Device) -> List[Flag]:
    """Flag an end-of-life / unsupported operating system from the OS guess."""
    os_guess = device.os_guess or ""
    for pattern, severity, label, confusable_with in EOL_OS_RULES:
        if pattern.search(os_guess):
            where = device.hostname or device.ip
            if confusable_with:
                return [Flag(
                    severity       = "WARNING",
                    category       = "SECURITY",
                    device_ip      = device.ip,
                    message        = f"Possible end-of-life operating system: {label} on {where} (unconfirmed)",
                    recommendation = (
                        f"Network fingerprinting cannot reliably tell {label} from "
                        f"{confusable_with}, so confirm the installed version on the "
                        f"device itself (winver) before acting. If it is genuinely "
                        f"{label}, upgrade or replace with a vendor-supported release; "
                        f"if it must remain, isolate it on a restricted VLAN."
                    ),
                )]
            return [Flag(
                severity       = severity,
                category       = "SECURITY",
                device_ip      = device.ip,
                message        = f"End-of-life operating system: {label} on {where}",
                recommendation = (
                    "Upgrade or replace with a vendor-supported release. "
                    "If it must remain, isolate it on a restricted VLAN."
                ),
            )]
    return []


def _check_database_ports(device: Device) -> List[Flag]:
    """Flag database services reachable on the LAN (open ports only)."""
    flags: List[Flag] = []
    for p in device.open_ports:
        if p.get("state") != "open":
            continue
        rule = DATABASE_PORTS.get(p["port"])
        if rule:
            name, severity, rec = rule
            flags.append(Flag(
                severity       = severity,
                category       = "SECURITY",
                device_ip      = device.ip,
                message        = f"{name} database port {p['port']} is exposed on {device.hostname or device.ip}",
                recommendation = rec,
            ))
    return flags


def _check_insecure_services(device: Device) -> List[Flag]:
    """Flag cleartext / legacy services (open ports only)."""
    flags: List[Flag] = []
    for p in device.open_ports:
        if p.get("state") != "open":
            continue
        rule = INSECURE_SERVICE_PORTS.get(p["port"])
        if rule:
            name, severity, rec = rule
            flags.append(Flag(
                severity       = severity,
                category       = "SECURITY",
                device_ip      = device.ip,
                message        = f"{name} (port {p['port']}) is a cleartext/legacy service on {device.hostname or device.ip}",
                recommendation = rec,
            ))
    return flags


def _check_outdated_versions(device: Device) -> List[Flag]:
    """Flag outdated service versions parsed from -sV banners (conservative)."""
    flags: List[Flag] = []
    for p in device.open_ports:
        if p.get("state") != "open":
            continue
        version = p.get("version", "") or ""
        banner = f"{p.get('service', '')} {version}".lower()
        for name, floor in OUTDATED_VERSION_RULES:
            if name in banner:
                m = _VERSION_RE.search(version)
                if m:
                    found = (int(m.group(1)), int(m.group(2)))
                    if found < floor:
                        flags.append(Flag(
                            severity       = "WARNING",
                            category       = "SECURITY",
                            device_ip      = device.ip,
                            message        = (
                                f"Outdated {name} {found[0]}.{found[1]} (port {p['port']}) "
                                f"on {device.hostname or device.ip}; minimum recommended is "
                                f"{floor[0]}.{floor[1]}"
                            ),
                            recommendation = f"Update {name} to a current supported release.",
                        ))
                break  # one rule per port
    return flags


def _cert_expiry_status(not_after: str, now: datetime.datetime) -> str:
    """Classify a cert's notAfter date relative to `now`.
    Returns 'expired' | 'expiring' | 'ok' | 'unknown'."""
    if not not_after:
        return "unknown"
    try:
        exp = datetime.datetime.fromisoformat(not_after)
    except ValueError:
        return "unknown"
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=datetime.timezone.utc)
    if exp < now:
        return "expired"
    if exp - now <= datetime.timedelta(days=_CERT_EXPIRY_WARN_DAYS):
        return "expiring"
    return "ok"


def _check_tls(device: Device, now: Optional[datetime.datetime] = None) -> List[Flag]:
    """Flag TLS/certificate weaknesses from probe data in device.tls (pure)."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    flags: List[Flag] = []
    for port, info in sorted((device.tls or {}).items()):
        host = device.hostname or device.ip
        cert = info.get("cert") or {}

        status = _cert_expiry_status(cert.get("not_after", ""), now)
        if status == "expired":
            flags.append(Flag("CRITICAL", "SECURITY", device.ip,
                f"Expired TLS certificate on {host}:{port}",
                "Renew the certificate immediately; clients will see security errors."))
        elif status == "expiring":
            flags.append(Flag("WARNING", "SECURITY", device.ip,
                f"TLS certificate on {host}:{port} expires within {_CERT_EXPIRY_WARN_DAYS} days",
                "Renew the certificate before it lapses."))

        key_bits = cert.get("key_bits") or 0
        if 0 < key_bits < 2048:
            flags.append(Flag("WARNING", "SECURITY", device.ip,
                f"Weak TLS key ({key_bits}-bit) on {host}:{port}",
                "Reissue the certificate with a 2048-bit or stronger key."))

        sig = (cert.get("sig_algo") or "").lower()
        if "md5" in sig or "sha1" in sig:
            flags.append(Flag("WARNING", "SECURITY", device.ip,
                f"Weak certificate signature ({cert.get('sig_algo')}) on {host}:{port}",
                "Reissue with a SHA-256 (or stronger) signature algorithm."))

        if cert.get("self_signed"):
            flags.append(Flag("INFO", "SECURITY", device.ip,
                f"Self-signed TLS certificate on {host}:{port}",
                "Acceptable for internal appliances; use a CA-issued cert for business services."))

        enabled = {p for p, on in (info.get("protocols") or {}).items() if on}
        obsolete = {"SSLv2", "SSLv3"} & enabled
        if obsolete:
            flags.append(Flag("CRITICAL", "SECURITY", device.ip,
                f"Obsolete SSL protocol ({', '.join(sorted(obsolete))}) enabled on {host}:{port}",
                "Disable SSLv2/SSLv3 entirely."))
        legacy = {"TLSv1.0", "TLSv1.1"} & enabled
        if legacy:
            flags.append(Flag("WARNING", "SECURITY", device.ip,
                f"Legacy TLS protocol ({', '.join(sorted(legacy))}) enabled on {host}:{port}",
                "Require TLS 1.2 or higher; disable TLS 1.0/1.1."))

        grade = (info.get("weakest_cipher") or "").upper()
        if grade in ("C", "D", "E", "F"):
            flags.append(Flag("WARNING", "SECURITY", device.ip,
                f"Weak TLS cipher grade {grade} on {host}:{port}",
                "Remove weak cipher suites; prefer modern AEAD ciphers (nmap grade A)."))
    return flags


def _parse_ssl_cert(text: str) -> dict:
    """Parse the raw text output of nmap's ssl-cert NSE script into a dict."""
    def grab(label):
        m = re.search(rf"{label}:[ \t]*(.+)", text)
        return m.group(1).strip() if m else ""

    subject = grab("Subject")
    issuer = grab("Issuer")
    try:
        key_bits = int(grab("Public Key bits"))
    except ValueError:
        key_bits = 0
    return {
        "subject":     subject,
        "issuer":      issuer,
        "not_before":  grab("Not valid before"),
        "not_after":   grab("Not valid after"),
        "self_signed": bool(subject) and subject == issuer,
        "key_bits":    key_bits,
        "sig_algo":    grab("Signature Algorithm"),
    }


def _parse_ssl_ciphers(text: str) -> dict:
    """Parse nmap's ssl-enum-ciphers output: enabled protocols + weakest grade."""
    protocols = {m.group(1): True
                 for m in re.finditer(r"(SSLv2|SSLv3|TLSv1\.[0-3]):", text)}
    gm = re.search(r"least strength:\s*([A-F])", text)
    return {"protocols": protocols, "weakest_cipher": gm.group(1) if gm else ""}


def _check_cves(device: Device) -> List[Flag]:
    """Match open-port service banners and software versions against CVE_RULES
    (pure, offline). Unparseable versions are skipped — no false positives."""
    flags: List[Flag] = []
    host = device.hostname or device.ip

    # (banner_for_product_match, label_for_message, version_string, port|None)
    targets = []
    for p in device.open_ports:
        if p.get("state") != "open":
            continue
        ver = p.get("version", "") or ""
        svc = p.get("service", "") or ""
        targets.append((f"{svc} {ver}".lower(), ver or svc, ver, p["port"]))
    for sw in device.software:
        name = sw.get("name", "") or ""
        targets.append((name.lower(), name, sw.get("version", "") or "", None))

    for banner, label, ver_str, port in targets:
        v = _parse_ver(ver_str)
        if not v:
            continue
        # Word-boundary match assumes space-separated banners (nmap -sV output);
        # a product glued to its version by a word char (e.g. "OpenSSH_7.2")
        # would not match. Never happens with the banners we build above.
        for rule in CVE_RULES:
            if (re.search(rf"\b{re.escape(rule.product)}\b", banner)
                    and _version_in_range(v, rule.introduced, rule.fixed)):
                loc = f"{host}:{port}" if port else host
                flags.append(Flag(
                    severity       = rule.severity,
                    category       = "SECURITY",
                    device_ip      = device.ip,
                    message        = f"{rule.cve_id} ({rule.title}) affects {label} on {loc}",
                    recommendation = f"{rule.recommendation} (CVSS {rule.cvss})",
                ))
    return flags


def _check_smb_shares(device: Device) -> List[Flag]:
    """Flag SMB shares reachable anonymously (pure). IPC$ is skipped."""
    flags: List[Flag] = []
    host = device.hostname or device.ip
    for share in device.smb_shares or []:
        name = share.get("name", "") or ""
        if name.upper() == "IPC$":
            continue
        access_raw = share.get("anonymous_access", "") or ""
        access = access_raw.upper()
        if "WRITE" in access:
            flags.append(Flag(
                severity       = "CRITICAL",
                category       = "SECURITY",
                device_ip      = device.ip,
                message        = f"Anonymously writable SMB share \\\\{host}\\{name} ({access_raw})",
                recommendation = ("Remove anonymous/guest access immediately; an anonymously "
                                  "writable share is a malware/ransomware drop point. Require "
                                  "authenticated access with least-privilege ACLs."),
            ))
        elif "READ" in access:
            if name.endswith("$"):
                flags.append(Flag(
                    severity       = "CRITICAL",
                    category       = "SECURITY",
                    device_ip      = device.ip,
                    message        = f"Anonymously readable administrative SMB share \\\\{host}\\{name}",
                    recommendation = ("An anonymously readable administrative share exposes the "
                                      "host filesystem. Remove anonymous access and restrict to "
                                      "administrators."),
                ))
            else:
                flags.append(Flag(
                    severity       = "WARNING",
                    category       = "SECURITY",
                    device_ip      = device.ip,
                    message        = f"Anonymously readable SMB share \\\\{host}\\{name}",
                    recommendation = ("Remove anonymous/guest read access; require authenticated "
                                      "access with least-privilege ACLs."),
                ))
    return flags


def _check_default_creds(device: Device) -> List[Flag]:
    """Flag confirmed default/weak credentials found by active testing (pure).
    Every finding is CRITICAL – a default/blank credential is direct
    unauthorized access."""
    flags: List[Flag] = []
    host = device.hostname or device.ip
    for entry in device.default_creds or []:
        service = entry.get("service", "service")
        port = entry.get("port", "")
        detail = entry.get("detail", "default/weak credentials")
        loc = f"{host}:{port}" if port else host
        flags.append(Flag(
            severity       = "CRITICAL",
            category       = "SECURITY",
            device_ip      = device.ip,
            message        = f"Default/weak credentials on {service} ({loc}): {detail}",
            recommendation = ("Change or disable this credential immediately – a "
                              "default or blank credential grants full unauthorized access."),
        ))
    return flags


def analyse_device(device: Device) -> List[Flag]:
    flags: List[Flag] = []
    port_set = {p["port"] for p in device.open_ports}

    # Risky open ports
    for port, (label, sev, rec) in RISKY_PORTS.items():
        if port in port_set:
            flags.append(Flag(
                severity       = sev,
                category       = "SECURITY",
                device_ip      = device.ip,
                message        = f"{label} (port {port}) is open on {device.hostname or device.ip}",
                recommendation = rec,
            ))

    # Default / unconfigured hostname
    if is_default_hostname(device.hostname):
        flags.append(Flag(
            severity       = "WARNING",
            category       = "CONFIGURATION",
            device_ip      = device.ip,
            message        = f"Unconfigured hostname detected: {device.hostname}",
            recommendation = "Rename to site naming standard. Indicates unmanaged / unprovisioned machine.",
        ))

    # Unreachable (firewalled / offline)
    if not device.is_reachable:
        flags.append(Flag(
            severity       = "INFO",
            category       = "INVENTORY",
            device_ip      = device.ip,
            message        = f"{device.ip} did not respond to detailed scan — possibly firewalled or offline",
            recommendation = "Investigate manually. Device may not be captured in full inventory.",
        ))

    # Flagged software
    for sw in device.software:
        if sw.get("flagged"):
            flags.append(Flag(
                severity       = sw.get("flag_severity", "WARNING"),
                category       = "COMPLIANCE",
                device_ip      = device.ip,
                message        = (
                    f"High-risk software detected: {sw['name']} "
                    f"[{sw.get('flag_reason','')}] on {device.hostname or device.ip}"
                ),
                recommendation = (
                    f"Review installation of '{sw['name']}'. "
                    "Remove if not business-justified or document exception."
                ),
            ))

    # Passive detection expansion (pure functions over already-collected data)
    flags.extend(_check_eol_os(device))
    flags.extend(_check_database_ports(device))
    flags.extend(_check_insecure_services(device))
    flags.extend(_check_outdated_versions(device))
    flags.extend(_check_tls(device))
    flags.extend(_check_cves(device))
    flags.extend(_check_smb_shares(device))
    flags.extend(_check_default_creds(device))

    return flags


# ── Risk scoring & summary ─────────────────────────────────────────────────────

def _risk_level(flags: List[Flag]) -> Tuple[str, int]:
    score = sum(3 if f.severity == "CRITICAL" else 1 if f.severity == "WARNING" else 0 for f in flags)
    level = "LOW" if score <= 3 else "MEDIUM" if score <= 9 else "HIGH"
    # A single CRITICAL finding must never be reported as LOW/MEDIUM: the
    # presence of any critical flag floors the level at HIGH regardless of the
    # aggregate additive score.
    if any(f.severity == "CRITICAL" for f in flags):
        level = "HIGH"
    return level, score


def build_summary(devices: List[Device], flags: List[Flag]) -> dict:
    level, score = _risk_level(flags)
    _now = datetime.datetime.now(datetime.timezone.utc)
    return {
        "total_devices":         len(devices),
        "reachable":             sum(1 for d in devices if d.is_reachable),
        "unreachable":           sum(1 for d in devices if not d.is_reachable),
        "total_flags":           len(flags),
        "critical_flags":        sum(1 for f in flags if f.severity == "CRITICAL"),
        "warning_flags":         sum(1 for f in flags if f.severity == "WARNING"),
        "info_flags":            sum(1 for f in flags if f.severity == "INFO"),
        "default_hostname_count":sum(1 for d in devices if is_default_hostname(d.hostname)),
        "rdp_count":             sum(1 for d in devices for p in d.open_ports if p["port"] == 3389),
        "smb_count":             sum(1 for d in devices for p in d.open_ports if p["port"] == 445),
        "software_flags":        sum(1 for d in devices for sw in d.software if sw.get("flagged")),
        "eol_os_count":          sum(1 for d in devices if _check_eol_os(d)),
        "exposed_db_count":      sum(len(_check_database_ports(d)) for d in devices),
        "tls_findings_count":    sum(len(_check_tls(d, _now)) for d in devices),
        "expiring_cert_count":   sum(
            1 for d in devices for info in (d.tls or {}).values()
            if _cert_expiry_status((info.get("cert") or {}).get("not_after", ""), _now)
               in ("expired", "expiring")
        ),
        "cve_findings_count":    sum(len(_check_cves(d)) for d in devices),
        "exposed_share_count":   sum(len(_check_smb_shares(d)) for d in devices),
        "default_cred_count":    sum(len(_check_default_creds(d)) for d in devices),
        "risk_level":            level,
        "risk_score":            score,
    }


# ── Headless orchestration ─────────────────────────────────────────────────────

def run_scan_result(
    client: ClientInfo,
    target: str,
    *,
    admin: Optional[bool] = None,
    fast: bool = True,
    deep: bool = True,
    software_inventory: bool = False,
    credentials: Optional[Tuple[str, str]] = None,
    check_default_creds: bool = False,
    local_ip: Optional[str] = None,
    on_progress=None,
) -> AuditResult:
    """Headless orchestration of the full scan pipeline: discovery -> per-host
    scan -> optional deep probe (TLS/SMB) -> optional default-credential probe
    -> optional software inventory -> analysis -> summary. Mirrors audit.py's
    non-interactive main() body, but is entirely silent: it NEVER prompts,
    NEVER writes files, and NEVER exits.

    `admin=None` defaults to `is_admin()`. `check_default_creds` runs the
    zero-iteration default-credential NSE checks against reachable devices;
    the engine never prompts for authorization — the caller (the CLI's
    interactive gate, or an agent's pre-authorized policy) decides this
    upfront and passes the already-made decision in.

    `local_ip`, if given, is recorded verbatim in scan_metadata["local_ip"]
    instead of being recomputed — callers that already detected/displayed
    the local IP (e.g. the CLI, which shows it during subnet selection)
    should pass their own value so the report reflects what the operator
    saw. When omitted (the default; e.g. headless/agent callers), the
    engine falls back to `get_local_ip()` as before.

    Returns the typed `AuditResult` so a caller with a richer display layer
    (the CLI) can drive tables/reports from typed data without a reserialize
    round-trip. `run_scan` is a thin wrapper that calls this and serializes
    the result via `dataclasses.asdict` for headless (agent) callers.

    `on_progress(event, data)`, if given, is called at coarse checkpoints so a
    caller can drive a live display:
      ("phase",     {"title": str})                          — section start
      ("discovery", {"msg": str})                             — sweep error
      ("discovery", {"live_ips": List[str]})                  — sweep done
      ("scan",      {"device": Device, "index": int, "total": int}) — per host
      ("probe",     {"msg": str})                             — TLS/SMB/WMI
      ("creds",     {"msg": str})                             — cred probe done
      ("analysis",  {"device": Device, "flags": List[Flag]})  — per-device
    """
    _start = time.time()
    if admin is None:
        admin = is_admin()

    nm = nmap.PortScanner()
    all_devices: List[Device] = []
    all_flags: List[Flag] = []

    # Phase 1 — Host discovery
    if on_progress:
        on_progress("phase", {"title": "Phase 1 — Host Discovery"})
    live_ips = phase_host_discovery(target, nm, on_progress=on_progress)
    if on_progress:
        on_progress("discovery", {"live_ips": live_ips})

    # Phase 2 — Detailed per-host scan
    if on_progress:
        on_progress("phase", {"title": "Phase 2 — Detailed Device Scan"})
    total = len(live_ips)
    for idx, ip in enumerate(live_ips, start=1):
        device = scan_single_host(ip, nm, admin, fast)
        all_devices.append(device)
        if on_progress:
            on_progress("scan", {"device": device, "index": idx, "total": total})

    # Phase 2.5 — Active probing (opt-in)
    if deep:
        if on_progress:
            on_progress("phase", {"title": "Phase 2.5 — Active Probing (TLS / SMB)"})
        phase_active_probe(all_devices, nm, on_progress=on_progress)

    # Phase 2.6 — Default-credential testing (opt-in; authorization is decided
    # by the caller before this is ever True — the engine never prompts)
    if check_default_creds:
        if on_progress:
            on_progress("phase", {"title": "Phase 2.6 — Default Credential Testing"})
        for device in all_devices:
            if not device.is_reachable:
                continue
            try:
                probe_default_creds(device, nm)
            except Exception as e:
                device.scan_notes += f" | credential probe failed: {e}"
        if on_progress:
            on_progress("creds", {"msg": "Credential testing complete."})

    # Phase 3 — Software inventory (opt-in)
    if software_inventory:
        if on_progress:
            on_progress("phase", {"title": "Phase 3 — Software Inventory"})
        phase_software_inventory(all_devices, credentials, on_progress=on_progress)

    # Phase 4 — Security analysis
    if on_progress:
        on_progress("phase", {"title": "Phase 4 — Security Analysis"})
    for device in all_devices:
        flags = analyse_device(device)
        device.flags      = [f.message for f in flags]
        device.risk_score = sum(3 if f.severity == "CRITICAL" else 1 if f.severity == "WARNING" else 0 for f in flags)
        all_flags.extend(flags)
        if on_progress:
            on_progress("analysis", {"device": device, "flags": flags})

    summary = build_summary(all_devices, all_flags)

    scan_metadata = {
        "tool_version":          VERSION,
        "scan_duration_seconds": round(time.time() - _start, 1),
        "subnet_scanned":        target,
        "nmap_version":          ".".join(str(v) for v in nm.nmap_version()),
        "admin_mode":            admin,
        "fast_mode":             fast,
        "deep_probe":            deep,
        "platform":              platform.system(),
        "local_ip":              local_ip if local_ip is not None else get_local_ip(),
        "mock":                  False,
    }

    return AuditResult(
        client        = client,
        devices       = all_devices,
        flags         = all_flags,
        summary       = summary,
        scan_metadata = scan_metadata,
    )


def run_scan(
    client: ClientInfo,
    target: str,
    *,
    admin: Optional[bool] = None,
    fast: bool = True,
    deep: bool = True,
    software_inventory: bool = False,
    credentials: Optional[Tuple[str, str]] = None,
    check_default_creds: bool = False,
    local_ip: Optional[str] = None,
    on_progress=None,
) -> dict:
    """Headless orchestration of the full scan pipeline. Thin wrapper over
    `run_scan_result` — see that function for the full phase/event contract.
    Kept separate so headless callers (the agent) get a JSON-safe 5-key
    payload dict (client/devices/flags/summary/scan_metadata) without needing
    the dataclasses, built here via dataclasses.asdict.
    """
    result = run_scan_result(
        client, target,
        admin=admin, fast=fast, deep=deep,
        software_inventory=software_inventory,
        credentials=credentials,
        check_default_creds=check_default_creds,
        local_ip=local_ip,
        on_progress=on_progress,
    )
    return {
        "client":        asdict(result.client),
        "devices":       [asdict(d) for d in result.devices],
        "flags":         [asdict(f) for f in result.flags],
        "summary":       result.summary,
        "scan_metadata": result.scan_metadata,
    }
