"""Task A1: the agent exposes a monitor-INDEPENDENT PSR public key, sourced from the
build (or env), never from config_update. Absent => backup subsystem stays disabled."""
import importlib
import os
import types


def _reload_config():
    import config
    return importlib.reload(config)


def test_baked_psr_pubkey_from_env(monkeypatch):
    monkeypatch.setenv('PSR_PROVENANCE_PUBKEY', 'AAAApublicKeyB64url')
    cfg = _reload_config()
    assert cfg.BAKED_PSR_PUBKEY == 'AAAApublicKeyB64url'


def test_baked_psr_pubkey_absent_is_none(monkeypatch):
    """Neither env nor build → None (backup subsystem stays dormant).

    This used to assume "no build_config value in the test tree either", which
    is false on any machine that has actually built an installer: build_config.py
    is gitignored but present there, and it bakes a real PSR_PROVENANCE_PUBKEY.
    So the test failed exactly on the developer machines that matter. Force the
    absent case explicitly instead of relying on the checkout being bare.
    """
    import sys
    monkeypatch.delenv('PSR_PROVENANCE_PUBKEY', raising=False)
    # Stand in for a build without a baked key: present but carrying no attrs.
    stub = types.ModuleType('build_config')
    monkeypatch.setitem(sys.modules, 'build_config', stub)
    cfg = _reload_config()
    assert cfg.BAKED_PSR_PUBKEY is None
