import os
import sys
import textwrap
from unittest.mock import patch, MagicMock
import pytest


def _import():
    import sudoers_preflight as sp
    return sp


def test_render_sudoers_contains_required_commands():
    sp = _import()
    text = sp._render_sudoers(agent_user="myuser")
    assert "myuser ALL=(root) NOPASSWD: /usr/bin/killall -HUP cupsd" in text
    assert "myuser ALL=(root) NOPASSWD: /usr/bin/killall coreaudiod" in text
    # Safety: no wildcards in command position, only in trailing arg
    for line in text.splitlines():
        if "ALL=(root) NOPASSWD:" in line:
            cmd = line.split("NOPASSWD:")[1].strip().split()[0]
            assert not cmd.endswith("*"), f"wildcard in command position: {line}"


def test_render_sudoers_includes_managed_header():
    sp = _import()
    text = sp._render_sudoers(agent_user="myuser")
    assert "# Managed by greyline-agent" in text
    assert "# DO NOT EDIT" in text


def test_render_sudoers_rejects_unsafe_username():
    sp = _import()
    with pytest.raises(ValueError):
        sp._render_sudoers("alice; rm -rf /")
    with pytest.raises(ValueError):
        sp._render_sudoers("space user")


def test_install_if_needed_skips_on_non_macos(monkeypatch):
    sp = _import()
    monkeypatch.setattr(sp.platform, "system", lambda: "Windows")
    write_mock = MagicMock()
    monkeypatch.setattr(sp, "_atomic_write_root_owned", write_mock)
    result = sp.install_if_needed()
    assert result.skipped is True
    assert "non-macos" in result.reason.lower()
    write_mock.assert_not_called()


def test_install_if_needed_no_op_when_file_already_correct(monkeypatch, tmp_path):
    sp = _import()
    monkeypatch.setattr(sp.platform, "system", lambda: "Darwin")
    expected = sp._render_sudoers(agent_user="myuser")
    fake_path = tmp_path / "greyline-agent"
    fake_path.write_text(expected)
    monkeypatch.setattr(sp, "_SUDOERS_PATH", str(fake_path))
    monkeypatch.setattr(sp, "_current_user", lambda: "myuser")
    write_mock = MagicMock()
    monkeypatch.setattr(sp, "_atomic_write_root_owned", write_mock)
    result = sp.install_if_needed()
    assert result.skipped is True
    assert "already" in result.reason.lower()
    write_mock.assert_not_called()


def test_install_if_needed_writes_when_missing(monkeypatch, tmp_path):
    sp = _import()
    monkeypatch.setattr(sp.platform, "system", lambda: "Darwin")
    missing = tmp_path / "greyline-agent"  # does not exist
    monkeypatch.setattr(sp, "_SUDOERS_PATH", str(missing))
    monkeypatch.setattr(sp, "_current_user", lambda: "myuser")
    captured = {}
    def fake_write(path, content, mode, owner_uid, owner_gid):
        captured["path"] = path
        captured["content"] = content
        captured["mode"] = mode
        captured["owner_uid"] = owner_uid
        captured["owner_gid"] = owner_gid
    monkeypatch.setattr(sp, "_atomic_write_root_owned", fake_write)
    # Also patch the sudo fallback so we don't actually invoke sudo from the test
    monkeypatch.setattr(sp, "_try_sudo_install", lambda content: fake_write(sp._SUDOERS_PATH, content, 0o440, 0, 0))
    # Force euid != 0 so we go through the sudo path (which we've also mocked)
    monkeypatch.setattr(sp.os, "geteuid", lambda: 1000, raising=False)
    result = sp.install_if_needed()
    assert result.skipped is False
    assert "installed" in result.reason.lower()
    assert captured["path"] == str(missing)
    assert "myuser ALL=(root) NOPASSWD:" in captured["content"]
    assert captured["mode"] == 0o440
    assert captured["owner_uid"] == 0  # root
    assert captured["owner_gid"] == 0  # wheel/root
