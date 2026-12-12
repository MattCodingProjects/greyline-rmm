import os
import platform
import sys
import socket
import uuid
import shutil
from dotenv import load_dotenv

# Packaged installs read .env from a stable config dir outside the bundle so
# re-installs don't wipe operator-set values. Source runs (tests, dev) keep
# loading the .env adjacent to config.py.
if getattr(sys, 'frozen', False):
    if platform.system() == 'Darwin':
        _config_path = '/usr/local/greyline-agent/.env'
    elif platform.system() == 'Windows':
        _config_path = r'C:\ProgramData\Greyline\.env'
    else:
        _config_path = os.path.join(os.path.dirname(sys.executable), '.env')
else:
    _config_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.env')
load_dotenv(_config_path)

# Absolute path of the .env we loaded above. The single source of truth for
# where agent-managed values (e.g. AGENT_TOKEN written at enrollment) must be
# persisted, so writes land where this module will read them back on restart.
CONFIG_PATH = _config_path

# Baked-in build defaults (embedded at build time; see build_config.example.py).
# .env values always win; baked values are the fallback so a fresh, un-onboarded
# install still knows SERVER_URL + bootstrap key.
try:
    import build_config as _build  # type: ignore
except Exception:
    _build = None

def _baked(attr, default=''):
    return (getattr(_build, attr, '') or default) if _build else default

# Server to report to — must be set via SERVER_URL env var or .env file.
SERVER_URL = os.getenv('SERVER_URL', '') or _baked('SERVER_URL')

# Secret shared with the server to authenticate this agent.
# Used for the initial enrollment; once enrolled the agent prefers AGENT_TOKEN.
AGENT_KEY = os.getenv('AGENT_KEY', '') or _baked('BOOTSTRAP_KEY') or 'change-me-agent-secret'

# Monitor-INDEPENDENT trust anchor for the backup subsystem (C1). PSR's Ed25519
# PUBLIC key (base64url), baked at build (or via env), NEVER taken from config_update.
# The agent verifies the signed backup repo descriptor + the fail-closed backup/
# containment actions against THIS key, so a compromised monitor can't swap it.
# Absent (older/dev build) => the backup subsystem stays disabled (safe, == dormant).
BAKED_PSR_PUBKEY = (os.getenv('PSR_PROVENANCE_PUBKEY', '').strip()
                    or _baked('PSR_PROVENANCE_PUBKEY') or None)
BAKED_PSR_KEY_ID = (os.getenv('PSR_PROVENANCE_KEY_ID', '').strip()
                    or _baked('PSR_PROVENANCE_KEY_ID') or 'psr-prod-1')
# Ready-to-use key list for the provenance gate's always-signed set. Empty (subsystem
# disabled) unless a public key is baked. NEVER populated from config_update.
BAKED_PSR_KEYS = ([{'keyId': BAKED_PSR_KEY_ID, 'pub': BAKED_PSR_PUBKEY}] if BAKED_PSR_PUBKEY else [])
# Pin file for the authenticated backup repo descriptor (C1), co-located with .env
# (ProgramData on a frozen Windows install), so it inherits the same SYSTEM-owned dir.
BACKUP_PIN_PATH = os.path.join(os.path.dirname(CONFIG_PATH), '.backup_repo_pin.json')

# Per-agent bearer token issued by the server on first successful enrollment.
# Populated automatically in .env; do not set by hand.
AGENT_TOKEN = os.getenv('AGENT_TOKEN', '').strip() or None

# Bootstrap key for first-run onboarding (same secret as AGENT_KEY).
BOOTSTRAP_KEY = AGENT_KEY
# Default country code for normalizing locally-typed phone numbers to E.164.
DEFAULT_COUNTRY_CODE = os.getenv('DEFAULT_COUNTRY_CODE', '') or _baked('DEFAULT_COUNTRY_CODE', '27')
# True once the device has been fully onboarded (marker written to .env).
ONBOARDED = os.getenv('ONBOARDED', '').strip() == '1'

# Human-readable name for this device (defaults to hostname)
CLIENT_NAME = os.getenv('CLIENT_NAME', socket.gethostname())

# Unique persistent ID for this device.
# Frozen Windows installs keep it in C:\ProgramData\Greyline\ alongside .env so
# all mutable agent state lives in one place the LocalSystem service can rewrite,
# and so moving/upgrading the exe never orphans the device identity. A one-time
# migration (in _load_or_create_id) copies any legacy exe-adjacent file forward.
# Non-frozen Windows (dev) and other platforms keep the historical locations.
if sys.platform == 'win32' and getattr(sys, 'frozen', False):
    _ID_FILE = r'C:\ProgramData\Greyline\.agent_id'
    _LEGACY_ID_FILE = os.path.join(os.path.dirname(sys.executable), '.agent_id')
elif sys.platform == 'win32':
    _ID_FILE = os.path.join(os.path.dirname(sys.executable), '.agent_id')
    _LEGACY_ID_FILE = None
else:
    _ID_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.agent_id')
    _LEGACY_ID_FILE = None

def _restrict_file_permissions(path):
    """Lock a file down to SYSTEM, Administrators, and the current user.

    On Windows the file may be created by the interactive user during onboarding
    but must remain readable by the LocalSystem service that runs the agent, so
    we grant SYSTEM + Administrators alongside the user — mirroring install-win.ps1's
    .env ACL. Granting ONLY the creating user (with inheritance stripped) would deny
    the service access to e.g. .agent_id and break startup / duplicate the device.
    Locale-independent well-known names (NT AUTHORITY\\SYSTEM, BUILTIN\\Administrators).
    """
    try:
        if sys.platform == 'win32':
            import subprocess
            grants = ['/grant:r', 'NT AUTHORITY\\SYSTEM:(R,W)',
                      '/grant:r', 'BUILTIN\\Administrators:(R,W)']
            username = os.environ.get('USERNAME', '')
            if username:
                grants += ['/grant:r', f'{username}:(R,W)']
            subprocess.run(['icacls', path, '/inheritance:r', *grants],
                           capture_output=True, creationflags=0x08000000)
        else:
            # macOS / Linux — owner read+write only
            os.chmod(path, 0o600)
    except Exception:
        pass  # Non-fatal — degraded security but agent still functions

def _load_or_create_id(id_file=None, legacy_id_file=None):
    """Return this device's stable id, migrating a legacy file forward if needed.

    Paths are injectable so the migration is testable off-Windows; both default
    to the module-level locations resolved above.
    """
    if id_file is None:
        id_file = _ID_FILE
    if legacy_id_file is None:
        legacy_id_file = _LEGACY_ID_FILE

    # One-time migration: target missing but a legacy file exists -> copy forward.
    if not os.path.exists(id_file) and legacy_id_file and os.path.exists(legacy_id_file):
        try:
            os.makedirs(os.path.dirname(id_file), exist_ok=True)
            shutil.copy2(legacy_id_file, id_file)
            _restrict_file_permissions(id_file)
        except Exception:
            # Never lose identity over a copy error — read the legacy file directly.
            with open(legacy_id_file) as f:
                return f.read().strip()

    if os.path.exists(id_file):
        with open(id_file) as f:
            return f.read().strip()

    new_id = str(uuid.uuid4())
    os.makedirs(os.path.dirname(id_file), exist_ok=True)
    with open(id_file, 'w') as f:
        f.write(new_id)
    _restrict_file_permissions(id_file)
    return new_id

CLIENT_ID = os.getenv('CLIENT_ID', _load_or_create_id())

# How often to collect and send health metrics (seconds)
HEALTH_INTERVAL = int(os.getenv('HEALTH_INTERVAL', '10'))

# How often to run the full security scan (seconds)
SECURITY_INTERVAL = int(os.getenv('SECURITY_INTERVAL', '30'))

# How often to run the server-health scan when this device is a server (seconds)
SERVER_HEALTH_INTERVAL = int(os.getenv('SERVER_HEALTH_INTERVAL', '60'))

# How often to run a scheduled backup (seconds; default = 24 hours)
BACKUP_INTERVAL = int(os.getenv('BACKUP_INTERVAL', str(24 * 60 * 60)))

# How often to run the ransomware canary + mass-change scan (seconds)
RANSOMWARE_INTERVAL = int(os.environ.get('RANSOMWARE_INTERVAL', 60))

# How often to run a network vulnerability scan (seconds; default = 24 hours)
SCAN_INTERVAL = int(os.getenv('SCAN_INTERVAL', str(24 * 60 * 60)))

# Whether to ENFORCE PSR action-provenance signatures. Default on.
# Set PROVENANCE_ENFORCE=off in .env to switch to log-but-allow mode.
PROVENANCE_ENFORCE = os.getenv('PROVENANCE_ENFORCE', 'on').strip().lower() != 'off'
# In-memory PSR public keys, populated from config_update.provenanceKeys.
# List of {keyId: str, pub: str} dicts (pub is base64url-encoded Ed25519 raw bytes).
PROVENANCE_KEYS: list = []
# In-memory operator public keys, populated from config_update.operatorKeys.
# List of {keyId: str, pub: str} dicts (pub is base64url-encoded Ed25519 raw bytes).
OPERATOR_KEYS: list = []
# In-memory chatbot (WhatsApp helpdesk) public keys, from config_update.chatbotKeys.
# List of {keyId: str, pub: str} dicts (pub is base64url-encoded Ed25519 raw bytes).
CHATBOT_KEYS: list = []
# Whether ALL dispatched actions must carry a valid signature (PSR or operator).
# Dormant default False until config_update sets operatorEnforce=True.
OPERATOR_ENFORCE: bool = False

# Server-delivered scan profile (updated by on_config_update). Disabled by
# default so a freshly-deployed agent scans nothing until enabled + scoped.
scan_profile = {
    'enabled': False,
    'approvedRanges': [],
    'schedule': {'cadence': 'off', 'hour': 2},
    'intensity': 'light',
}

def validate():
    """Validate required config at startup. Exits with a clear message if misconfigured."""
    errors = []
    if not SERVER_URL:
        errors.append('SERVER_URL is not set. Set it in .env or as an environment variable.')
    elif not SERVER_URL.startswith('https://') and not SERVER_URL.startswith('http://'):
        errors.append(f'SERVER_URL must start with http:// or https:// (got: {SERVER_URL!r}).')
    elif SERVER_URL.startswith('http://') and not SERVER_URL.startswith('http://localhost') and not SERVER_URL.startswith('http://127.'):
        import logging
        logging.getLogger(__name__).warning(
            'SERVER_URL uses plain HTTP (%s). Use HTTPS in production to prevent interception.', SERVER_URL
        )
    if not AGENT_KEY and not AGENT_TOKEN:
        errors.append('Neither AGENT_KEY nor AGENT_TOKEN is set. Set at least one in .env.')
    if errors:
        for msg in errors:
            print(f'[CONFIG ERROR] {msg}', file=sys.stderr)
        sys.exit(1)
