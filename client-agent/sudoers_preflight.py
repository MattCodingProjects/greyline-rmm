"""macOS sudoers preflight. Installs /etc/sudoers.d/greyline-agent at
agent startup with an exact NOPASSWD allowlist of privileged commands
Wave 1 actions need. Idempotent. No-op on non-macOS.

Why: agent runs as the logged-in user on macOS. reset_printing_system
and restart_audio need root to killall cupsd / coreaudiod. Rather than
running the whole agent as root, we grant root for an exact set of
commands via sudoers — same pattern Datto/Kaseya/NinjaOne use.
"""

from dataclasses import dataclass
import getpass
import os
import platform
import re
import subprocess
import tempfile

_SUDOERS_PATH = "/etc/sudoers.d/greyline-agent"
_MANAGED_HEADER = "# Managed by greyline-agent\n# DO NOT EDIT — regenerated at agent startup"

_REQUIRED_COMMANDS = (
    "/usr/bin/killall -HUP cupsd",
    "/usr/bin/killall coreaudiod",
)

_SAFE_USERNAME = re.compile(r"^[A-Za-z0-9._-]+$")


@dataclass
class PreflightResult:
    skipped: bool
    reason: str


def _current_user() -> str:
    return getpass.getuser()


def _render_sudoers(agent_user: str) -> str:
    if not _SAFE_USERNAME.fullmatch(agent_user):
        raise ValueError(f"unsafe username for sudoers: {agent_user!r}")
    lines = [_MANAGED_HEADER]
    for cmd in _REQUIRED_COMMANDS:
        lines.append(f"{agent_user} ALL=(root) NOPASSWD: {cmd}")
    lines.append("")  # trailing newline
    return "\n".join(lines)


def _atomic_write_root_owned(path: str, content: str, mode: int, owner_uid: int, owner_gid: int) -> None:
    """Write content to path with the given mode/owner, atomically.

    Uses a temporary file in the same directory followed by os.rename so a
    half-written sudoers file never exists on disk. The caller must be
    running as root (or via sudo) for chown to succeed.
    """
    parent = os.path.dirname(path) or "/"
    fd, tmp = tempfile.mkstemp(prefix=".greyline-sudoers-", dir=parent)
    try:
        with os.fdopen(fd, "w") as f:
            f.write(content)
        os.chmod(tmp, mode)
        os.chown(tmp, owner_uid, owner_gid)
        os.rename(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _try_sudo_install(content: str) -> None:
    """Write the sudoers file via a single `sudo install` invocation,
    ensuring mode + owner are set atomically with the copy. No window where
    the file exists with wrong perms.

    Requires that the operator has run the agent's first-time enrollment
    with admin / sudo available. After that, the file is in place and
    subsequent startups no-op via the "already correct" branch.
    """
    fd, tmp = tempfile.mkstemp(prefix=".greyline-sudoers-stage-")
    try:
        with os.fdopen(fd, "w") as f:
            f.write(content)
        p = subprocess.run(
            [
                "sudo", "-n", "install",
                "-m", "0440", "-o", "root", "-g", "wheel",
                tmp, _SUDOERS_PATH,
            ],
            capture_output=True,
            check=False,
        )
        if p.returncode != 0:
            raise PermissionError(
                f"sudo install failed (likely no NOPASSWD yet — must be run with "
                f"admin during enrollment). stderr: {p.stderr.decode(errors='replace')}"
            )
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass


def install_if_needed() -> PreflightResult:
    """Install the sudoers entry if not already correct. Idempotent."""
    if platform.system() != "Darwin":
        return PreflightResult(skipped=True, reason="non-macOS, no sudoers preflight needed")

    user = _current_user()
    expected = _render_sudoers(user)

    if os.path.exists(_SUDOERS_PATH):
        try:
            with open(_SUDOERS_PATH) as f:
                current = f.read()
            if current == expected:
                return PreflightResult(skipped=True, reason="sudoers already correct")
        except PermissionError:
            # We can't read the file as the agent's user, so treat as "needs install"
            pass

    # File missing or stale — must write as root
    if os.geteuid() == 0:
        _atomic_write_root_owned(_SUDOERS_PATH, expected, mode=0o440, owner_uid=0, owner_gid=0)
        return PreflightResult(skipped=False, reason="sudoers installed (running as root)")
    else:
        _try_sudo_install(expected)
        return PreflightResult(skipped=False, reason="sudoers installed via sudo install")
