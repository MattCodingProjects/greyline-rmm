"""Platform-aware installed-app inventory scanner.

Returns a list of dicts:
    {"name": str, "version": str, "outdated": bool, "latestVersion": str | None}

Linux is unsupported and returns []. macOS scans /Applications/*.app + reads
Info.plist; outdated annotation is best-effort via `brew outdated --cask --json=v2`.
Windows enumerates uninstall registry keys; outdated annotation via `winget upgrade`.
"""
import json
import plistlib
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

# Human app names whose normalized slug doesn't match the Homebrew cask token.
_CASK_ALIASES = {
    'vs-code': 'visual-studio-code',
    'visual-studio-code': 'visual-studio-code',
}

# Vendor/prefix tokens too generic to use as a single-token winget match —
# matching on these alone tags dozens of unrelated entries as outdated.
_GENERIC_TOKENS = {
    'microsoft', 'windows', 'adobe', 'google', 'apache', 'python', 'java',
    'mozilla', 'intel', 'nvidia', 'amd', 'oracle', 'dell', 'hp', 'realtek',
}


def _slugify(name: str) -> str:
    """Normalize a display name toward a Homebrew-cask-style slug.

    Lowercases, drops a trailing standalone version number (so "1Password 7"
    -> "1password"), and collapses runs of non-alphanumerics to single hyphens.
    """
    s = name.lower().strip()
    s = re.sub(r'\s+v?\d+(\.\d+)*$', '', s)
    s = re.sub(r'[^a-z0-9]+', '-', s).strip('-')
    return s


def scan_installed_apps() -> list[dict[str, Any]]:
    if sys.platform == 'darwin':
        return _scan_macos()
    if sys.platform == 'win32':
        return _scan_windows()
    return []


def _scan_macos() -> list[dict[str, Any]]:
    apps: list[dict[str, Any]] = []
    for app_dir in Path('/Applications').glob('*.app'):
        plist = app_dir / 'Contents' / 'Info.plist'
        if not plist.exists():
            continue
        try:
            with open(plist, 'rb') as f:
                info = plistlib.load(f)
        except Exception:
            continue
        name = info.get('CFBundleName') or app_dir.stem
        version = (
            info.get('CFBundleShortVersionString')
            or info.get('CFBundleVersion')
            or '—'
        )
        apps.append({
            'name': str(name),
            'version': str(version),
            'outdated': False,
            'latestVersion': None,
        })

    # Annotate outdated via brew (best-effort)
    try:
        r = subprocess.run(
            ['brew', 'outdated', '--cask', '--json=v2'],
            capture_output=True, text=True, timeout=15,
        )
        if r.returncode == 0:
            data = json.loads(r.stdout or '{}')
            outdated_map: dict[str, str | None] = {}
            for c in data.get('casks', []):
                current = c.get('current_version')
                # The cask identifier may arrive as a list of display names or a
                # bare token string depending on brew version — normalize both,
                # plus any explicit token field, into slug keys.
                candidates: list[str] = []
                name_field = c.get('name')
                if isinstance(name_field, list):
                    candidates.extend(str(n) for n in name_field)
                elif isinstance(name_field, str):
                    candidates.append(name_field)
                for tok_key in ('token', 'full_token'):
                    if isinstance(c.get(tok_key), str):
                        candidates.append(c[tok_key])
                for cand in candidates:
                    slug = _slugify(cand)
                    if slug:
                        outdated_map[slug] = current
            for app in apps:
                slug = _slugify(app['name'])
                slug = _CASK_ALIASES.get(slug, slug)
                if slug in outdated_map:
                    app['outdated'] = True
                    app['latestVersion'] = outdated_map[slug]
    except Exception:
        pass

    return apps


def _scan_windows() -> list[dict[str, Any]]:
    apps: list[dict[str, Any]] = []
    try:
        import winreg
    except ImportError:
        return apps

    HIVES = [
        (winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'),
        (winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'),
        (winreg.HKEY_CURRENT_USER,  r'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'),
    ]
    seen: set[tuple[str, str]] = set()
    for hive, path in HIVES:
        try:
            root = winreg.OpenKey(hive, path)
        except OSError:
            continue
        i = 0
        while True:
            try:
                subkey_name = winreg.EnumKey(root, i)
            except OSError:
                break
            i += 1
            try:
                with winreg.OpenKey(root, subkey_name) as sub:
                    name, _ = winreg.QueryValueEx(sub, 'DisplayName')
                    try:
                        version, _ = winreg.QueryValueEx(sub, 'DisplayVersion')
                    except OSError:
                        version = '—'
            except OSError:
                continue
            if not name or (name, version) in seen:
                continue
            seen.add((name, version))
            apps.append({
                'name': str(name),
                'version': str(version),
                'outdated': False,
                'latestVersion': None,
            })

    # Annotate outdated via winget (best-effort substring match)
    try:
        r = subprocess.run(
            ['winget', 'upgrade', '--include-unknown', '--accept-source-agreements'],
            capture_output=True, text=True, timeout=30,
        )
        if r.returncode == 0:
            text = (r.stdout or '').lower()
            for app in apps:
                name_lower = (app['name'] or '').strip().lower()
                if not name_lower:
                    continue
                # Prefer a word-boundary match on the FULL display name. The old
                # leading-token substring match tagged everything starting with
                # "Microsoft" as outdated.
                matched = re.search(r'\b' + re.escape(name_lower) + r'\b', text) is not None
                if not matched:
                    tokens = name_lower.split()
                    first_token = tokens[0] if tokens else ''
                    # Fall back to the leading token only if it's distinctive:
                    # long enough and not a generic vendor prefix.
                    if len(first_token) >= 4 and first_token not in _GENERIC_TOKENS:
                        matched = re.search(r'\b' + re.escape(first_token) + r'\b', text) is not None
                if matched:
                    app['outdated'] = True
    except Exception:
        pass

    return apps
