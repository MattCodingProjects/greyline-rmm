"""Parameterized-targeting allowlist used by restart_app / clear_app_cache / update_app.

One entry per supported app. Each entry knows everything any of those actions
needs on every supported OS. Add new apps here — handlers pick up new entries
automatically.
"""

from dataclasses import dataclass
from typing import Dict, Sequence


@dataclass(frozen=True)
class KnownApp:
    key: str
    display_name: str
    process_name: Dict[str, str]        # OS -> exe/process name to taskkill or pkill on
    launch_path: Dict[str, str]         # OS -> absolute path passed to `open -a` or Start-Process
    cache_paths: Dict[str, Sequence[str]]  # OS -> absolute paths (may include env vars / ~)
    package_manager: Dict[str, Sequence[str]]  # OS -> argv prefix, e.g. ("brew", "--cask", "google-chrome")


_R: Dict[str, Dict] = {
    "chrome": {
        "display_name": "Google Chrome",
        "process_name": {"darwin": "Google Chrome", "win32": "chrome.exe"},
        "launch_path": {"darwin": "/Applications/Google Chrome.app", "win32": r"C:\Program Files\Google\Chrome\Application\chrome.exe"},
        "cache_paths": {
            "darwin": ["~/Library/Caches/Google/Chrome", "~/Library/Application Support/Google/Chrome/Default/Cache"],
            "win32":  [r"%LOCALAPPDATA%\Google\Chrome\User Data\Default\Cache"],
        },
        "package_manager": {"darwin": ("brew", "--cask", "google-chrome"), "win32": ("winget", "Google.Chrome")},
    },
    "firefox": {
        "display_name": "Firefox",
        "process_name": {"darwin": "firefox", "win32": "firefox.exe"},
        "launch_path": {"darwin": "/Applications/Firefox.app", "win32": r"C:\Program Files\Mozilla Firefox\firefox.exe"},
        "cache_paths": {
            "darwin": ["~/Library/Caches/Firefox"],
            "win32":  [r"%LOCALAPPDATA%\Mozilla\Firefox\Profiles"],
        },
        "package_manager": {"darwin": ("brew", "--cask", "firefox"), "win32": ("winget", "Mozilla.Firefox")},
    },
    "edge": {
        "display_name": "Microsoft Edge",
        "process_name": {"darwin": "Microsoft Edge", "win32": "msedge.exe"},
        "launch_path": {"darwin": "/Applications/Microsoft Edge.app", "win32": r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"},
        "cache_paths": {
            "darwin": ["~/Library/Caches/Microsoft Edge", "~/Library/Application Support/Microsoft Edge/Default/Cache"],
            "win32":  [r"%LOCALAPPDATA%\Microsoft\Edge\User Data\Default\Cache"],
        },
        "package_manager": {"darwin": ("brew", "--cask", "microsoft-edge"), "win32": ("winget", "Microsoft.Edge")},
    },
    "teams": {
        "display_name": "Microsoft Teams",
        "process_name": {"darwin": "Microsoft Teams", "win32": "ms-teams.exe"},
        "launch_path": {"darwin": "/Applications/Microsoft Teams.app", "win32": r"C:\Program Files\WindowsApps\MSTeams_*.exe"},
        "cache_paths": {
            "darwin": ["~/Library/Caches/com.microsoft.teams2", "~/Library/Group Containers/UBF8T346G9.com.microsoft.teams"],
            "win32":  [r"%LOCALAPPDATA%\Packages\MSTeams_8wekyb3d8bbwe\LocalCache"],
        },
        "package_manager": {"darwin": ("brew", "--cask", "microsoft-teams"), "win32": ("winget", "Microsoft.Teams")},
    },
    "outlook": {
        "display_name": "Microsoft Outlook",
        "process_name": {"darwin": "Microsoft Outlook", "win32": "OUTLOOK.EXE"},
        "launch_path": {"darwin": "/Applications/Microsoft Outlook.app", "win32": r"C:\Program Files\Microsoft Office\root\Office16\OUTLOOK.EXE"},
        "cache_paths": {
            "darwin": ["~/Library/Caches/com.microsoft.Outlook", "~/Library/Group Containers/UBF8T346G9.Office/Outlook/Outlook 15 Profiles"],
            "win32":  [r"%LOCALAPPDATA%\Microsoft\Outlook"],
        },
        "package_manager": {"darwin": ("brew", "--cask", "microsoft-outlook"), "win32": ("winget", "Microsoft.Outlook")},
    },
    "slack": {
        "display_name": "Slack",
        "process_name": {"darwin": "Slack", "win32": "slack.exe"},
        "launch_path": {"darwin": "/Applications/Slack.app", "win32": r"%LOCALAPPDATA%\slack\slack.exe"},
        "cache_paths": {
            "darwin": ["~/Library/Caches/com.tinyspeck.slackmacgap", "~/Library/Application Support/Slack/Cache"],
            "win32":  [r"%APPDATA%\Slack\Cache"],
        },
        "package_manager": {"darwin": ("brew", "--cask", "slack"), "win32": ("winget", "SlackTechnologies.Slack")},
    },
    "zoom": {
        "display_name": "Zoom",
        "process_name": {"darwin": "zoom.us", "win32": "Zoom.exe"},
        "launch_path": {"darwin": "/Applications/zoom.us.app", "win32": r"%APPDATA%\Zoom\bin\Zoom.exe"},
        "cache_paths": {
            "darwin": ["~/Library/Caches/us.zoom.xos", "~/Library/Application Support/zoom.us/data"],
            "win32":  [r"%APPDATA%\Zoom\data"],
        },
        "package_manager": {"darwin": ("brew", "--cask", "zoom"), "win32": ("winget", "Zoom.Zoom")},
    },
    "onedrive": {
        "display_name": "OneDrive",
        "process_name": {"darwin": "OneDrive", "win32": "OneDrive.exe"},
        "launch_path": {"darwin": "/Applications/OneDrive.app", "win32": r"%LOCALAPPDATA%\Microsoft\OneDrive\OneDrive.exe"},
        "cache_paths": {
            "darwin": ["~/Library/Caches/com.microsoft.OneDrive"],
            "win32":  [r"%LOCALAPPDATA%\Microsoft\OneDrive\setup\logs"],
        },
        "package_manager": {"darwin": ("brew", "--cask", "onedrive"), "win32": ("winget", "Microsoft.OneDrive")},
    },
}


APP_REGISTRY: Dict[str, KnownApp] = {
    k: KnownApp(
        key=k,
        display_name=v["display_name"],
        process_name=v["process_name"],
        launch_path=v["launch_path"],
        cache_paths=v["cache_paths"],
        package_manager=v["package_manager"],
    )
    for k, v in _R.items()
}


def get_app(key: str) -> KnownApp:
    """Look up an app by its key. Raises KeyError on unknown."""
    if key not in APP_REGISTRY:
        raise KeyError(key)
    return APP_REGISTRY[key]
