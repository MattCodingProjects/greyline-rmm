import json
import sys
from unittest.mock import MagicMock, patch
import pytest

sys.modules.setdefault('psutil', MagicMock())


def test_returns_empty_on_linux(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'linux')
    import importlib
    import inventory
    importlib.reload(inventory)
    assert inventory.scan_installed_apps() == []


def test_macos_scans_applications_directory(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'darwin')
    import importlib
    import inventory
    importlib.reload(inventory)

    fake_chrome = MagicMock()
    fake_chrome.stem = 'Google Chrome'
    fake_chrome.__truediv__ = lambda self, p: MagicMock(exists=lambda: True)
    fake_plist_data = {
        'CFBundleName': 'Google Chrome',
        'CFBundleShortVersionString': '124.0.6367.119',
    }

    with patch('inventory.Path') as mock_path, \
         patch('inventory.plistlib.load', return_value=fake_plist_data), \
         patch('inventory.subprocess.run') as mock_run, \
         patch('builtins.open', MagicMock()):
        mock_path('/Applications').glob.return_value = [fake_chrome]
        mock_run.return_value = MagicMock(returncode=1, stdout='', stderr='')

        apps = inventory.scan_installed_apps()
        assert len(apps) == 1
        assert apps[0]['name'] == 'Google Chrome'
        assert apps[0]['version'] == '124.0.6367.119'
        assert apps[0]['outdated'] is False
        assert apps[0]['latestVersion'] is None


def test_macos_marks_outdated_via_brew(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'darwin')
    import importlib
    import inventory
    importlib.reload(inventory)

    fake_chrome = MagicMock()
    fake_chrome.stem = 'Google Chrome'
    fake_chrome.__truediv__ = lambda self, p: MagicMock(exists=lambda: True)
    fake_plist_data = {
        'CFBundleName': 'Google Chrome',
        'CFBundleShortVersionString': '124.0.6367.119',
    }
    brew_output = json.dumps({
        'casks': [{'name': ['google-chrome'], 'current_version': '124.0.6367.207'}],
    })

    with patch('inventory.Path') as mock_path, \
         patch('inventory.plistlib.load', return_value=fake_plist_data), \
         patch('inventory.subprocess.run') as mock_run, \
         patch('builtins.open', MagicMock()):
        mock_path('/Applications').glob.return_value = [fake_chrome]
        mock_run.return_value = MagicMock(returncode=0, stdout=brew_output, stderr='')

        apps = inventory.scan_installed_apps()
        assert apps[0]['outdated'] is True
        assert apps[0]['latestVersion'] == '124.0.6367.207'


def test_macos_handles_brew_missing(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'darwin')
    import importlib
    import inventory
    importlib.reload(inventory)

    fake_app = MagicMock()
    fake_app.stem = 'TextEdit'
    fake_app.__truediv__ = lambda self, p: MagicMock(exists=lambda: True)
    fake_plist_data = {'CFBundleName': 'TextEdit', 'CFBundleShortVersionString': '1.20'}

    with patch('inventory.Path') as mock_path, \
         patch('inventory.plistlib.load', return_value=fake_plist_data), \
         patch('inventory.subprocess.run', side_effect=FileNotFoundError('brew')), \
         patch('builtins.open', MagicMock()):
        mock_path('/Applications').glob.return_value = [fake_app]

        apps = inventory.scan_installed_apps()
        assert len(apps) == 1
        assert apps[0]['outdated'] is False


def test_slugify_strips_trailing_version_and_normalizes():
    import importlib
    import inventory
    importlib.reload(inventory)
    assert inventory._slugify('Google Chrome') == 'google-chrome'
    assert inventory._slugify('1Password 7') == '1password'
    assert inventory._slugify('Visual Studio Code') == 'visual-studio-code'
    assert inventory._slugify('VS Code') == 'vs-code'


def _run_macos_scan(monkeypatch, app_name, plist_version, brew_output):
    monkeypatch.setattr(sys, 'platform', 'darwin')
    import importlib
    import inventory
    importlib.reload(inventory)

    fake_app = MagicMock()
    fake_app.stem = app_name
    fake_app.__truediv__ = lambda self, p: MagicMock(exists=lambda: True)
    fake_plist_data = {'CFBundleName': app_name, 'CFBundleShortVersionString': plist_version}

    with patch('inventory.Path') as mock_path, \
         patch('inventory.plistlib.load', return_value=fake_plist_data), \
         patch('inventory.subprocess.run') as mock_run, \
         patch('builtins.open', MagicMock()):
        mock_path('/Applications').glob.return_value = [fake_app]
        mock_run.return_value = MagicMock(returncode=0, stdout=brew_output, stderr='')
        return inventory.scan_installed_apps()


def test_macos_matches_vs_code_alias(monkeypatch):
    brew_output = json.dumps({'casks': [{'name': ['visual-studio-code'], 'current_version': '1.90'}]})
    apps = _run_macos_scan(monkeypatch, 'VS Code', '1.89', brew_output)
    assert apps[0]['outdated'] is True
    assert apps[0]['latestVersion'] == '1.90'


def test_macos_matches_app_with_trailing_version_in_name(monkeypatch):
    brew_output = json.dumps({'casks': [{'name': ['1password'], 'current_version': '7.9'}]})
    apps = _run_macos_scan(monkeypatch, '1Password 7', '7.8', brew_output)
    assert apps[0]['outdated'] is True
    assert apps[0]['latestVersion'] == '7.9'


def test_macos_matches_cask_token_string_form(monkeypatch):
    # Some brew versions emit the cask identifier as a bare token, not a list.
    brew_output = json.dumps({'casks': [{'token': 'google-chrome', 'current_version': '125.0'}]})
    apps = _run_macos_scan(monkeypatch, 'Google Chrome', '124.0', brew_output)
    assert apps[0]['outdated'] is True
    assert apps[0]['latestVersion'] == '125.0'


class _FakeSub:
    def __init__(self, values):
        self._values = values
    def __enter__(self):
        return self
    def __exit__(self, *a):
        return False


def _make_fake_winreg(entries):
    """A winreg double whose first hive enumerates `entries` (name, version)."""
    winreg = MagicMock()
    winreg.HKEY_LOCAL_MACHINE = 0
    winreg.HKEY_CURRENT_USER = 1
    root = object()
    state = {'opened': False}

    def open_key(a, b=None):
        if a in (0, 1):  # top-level hive open — only the first yields apps
            if state['opened']:
                raise OSError()
            state['opened'] = True
            return root
        idx = int(str(b)[1:])  # subkey name like 'k0'
        name, version = entries[idx]
        return _FakeSub({'DisplayName': name, 'DisplayVersion': version})

    def enum_key(_root, i):
        if i < len(entries):
            return f'k{i}'
        raise OSError()

    winreg.OpenKey.side_effect = open_key
    winreg.EnumKey.side_effect = enum_key
    winreg.QueryValueEx.side_effect = lambda sub, key: (sub._values[key], 1)
    return winreg


def test_windows_full_name_match_not_generic_prefix(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'win32')
    import importlib
    import inventory
    importlib.reload(inventory)

    fake_winreg = _make_fake_winreg([('Microsoft Edge', '120.0'), ('Microsoft Teams', '1.0')])
    monkeypatch.setitem(sys.modules, 'winreg', fake_winreg)

    # winget reports only "Microsoft Edge" as upgradeable.
    winget_text = (
        'Name                 Id                  Version    Available\n'
        '---------------------------------------------------------------\n'
        'Microsoft Edge       Microsoft.Edge      120.0      121.0\n'
    )
    with patch('inventory.subprocess.run') as mock_run:
        mock_run.return_value = MagicMock(returncode=0, stdout=winget_text, stderr='')
        apps = inventory.scan_installed_apps()

    by_name = {a['name']: a for a in apps}
    assert by_name['Microsoft Edge']['outdated'] is True
    # "Microsoft Teams" must NOT be flagged just because "Microsoft" appears.
    assert by_name['Microsoft Teams']['outdated'] is False


def test_windows_marks_distinctive_token(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'win32')
    import importlib
    import inventory
    importlib.reload(inventory)

    fake_winreg = _make_fake_winreg([('Slack', '4.0.0')])
    monkeypatch.setitem(sys.modules, 'winreg', fake_winreg)

    winget_text = (
        'Name     Id            Version   Available\n'
        '-------------------------------------------\n'
        'Slack    SlackT.Slack  4.0.0     4.1.0\n'
    )
    with patch('inventory.subprocess.run') as mock_run:
        mock_run.return_value = MagicMock(returncode=0, stdout=winget_text, stderr='')
        apps = inventory.scan_installed_apps()

    assert apps[0]['name'] == 'Slack'
    assert apps[0]['outdated'] is True


def test_macos_skips_apps_without_info_plist(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'darwin')
    import importlib
    import inventory
    importlib.reload(inventory)

    fake_app = MagicMock()
    fake_app.stem = 'Broken'
    fake_app.__truediv__ = lambda self, p: MagicMock(exists=lambda: False)

    with patch('inventory.Path') as mock_path, \
         patch('inventory.subprocess.run') as mock_run:
        mock_path('/Applications').glob.return_value = [fake_app]
        mock_run.return_value = MagicMock(returncode=1, stdout='', stderr='')

        apps = inventory.scan_installed_apps()
        assert apps == []
