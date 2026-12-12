# Baked-in build defaults. Copy to build_config.py and fill before building the
# distributable agent. build_config.py is gitignored.
#
# Enrollment-code onboarding (recommended):
#   The operator creates a code in the dashboard and hands it to the technician.
#   The agent's GUI collects only Enrollment Code / Name / Number — no company
#   name is needed and BOOTSTRAP_KEY is NOT required (the code is the credential).
#   Leave BOOTSTRAP_KEY blank when distributing code-based builds.
#
# Legacy bootstrap-key onboarding:
#   Set BOOTSTRAP_KEY to match the server's AGENT_KEY.  The GUI will ask for
#   Company / Name / Number.  Avoid this path for new deployments.
SERVER_URL = ""        # e.g. "https://monitor.example.com"
BOOTSTRAP_KEY = ""     # legacy path only — not required for enrollment-code onboarding
DEFAULT_COUNTRY_CODE = "27"   # South Africa; used to normalize local numbers to E.164
# PSR provenance PUBLIC key (base64url, raw 32-byte Ed25519), the monitor-independent
# trust anchor for the backup subsystem (C1). Leave EMPTY in dev/non-backup builds →
# the backup subsystem stays disabled. Set to PSR's psr-prod-1 public key at go-live.
PSR_PROVENANCE_PUBKEY = ""
