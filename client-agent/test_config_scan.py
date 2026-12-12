"""Tests for scan config: SCAN_INTERVAL and scan_profile."""
import sys
import importlib
import os


def _load_config():
    """Reload config module to pick up changed env vars."""
    sys.modules.pop('config', None)
    return importlib.import_module('config')


def test_scan_interval_exists_and_is_int():
    """SCAN_INTERVAL exists and is an int."""
    config = _load_config()
    assert hasattr(config, 'SCAN_INTERVAL')
    assert isinstance(config.SCAN_INTERVAL, int)


def test_scan_interval_defaults_to_24_hours():
    """SCAN_INTERVAL defaults to 86400 (24 hours) when env var is unset."""
    # Ensure the env var is not set
    if 'SCAN_INTERVAL' in os.environ:
        del os.environ['SCAN_INTERVAL']
    config = _load_config()
    assert config.SCAN_INTERVAL == 86400


def test_scan_interval_respects_env_var():
    """SCAN_INTERVAL respects the SCAN_INTERVAL env var when set."""
    os.environ['SCAN_INTERVAL'] = '3600'
    config = _load_config()
    assert config.SCAN_INTERVAL == 3600
    # Clean up
    del os.environ['SCAN_INTERVAL']


def test_scan_profile_exists():
    """scan_profile exists as a module attribute."""
    config = _load_config()
    assert hasattr(config, 'scan_profile')


def test_scan_profile_has_correct_disabled_default_shape():
    """scan_profile has the exact disabled-default shape."""
    config = _load_config()
    profile = config.scan_profile

    # Check all expected keys exist
    assert 'enabled' in profile
    assert 'approvedRanges' in profile
    assert 'schedule' in profile
    assert 'intensity' in profile

    # Check exact values for disabled default
    assert profile['enabled'] is False
    assert profile['approvedRanges'] == []
    assert isinstance(profile['schedule'], dict)
    assert profile['schedule']['cadence'] == 'off'
    assert profile['schedule']['hour'] == 2
    assert profile['intensity'] == 'light'

    # Check no extra keys
    assert set(profile.keys()) == {'enabled', 'approvedRanges', 'schedule', 'intensity'}
    assert set(profile['schedule'].keys()) == {'cadence', 'hour'}
