"""Tests for agent auto-enrollment logic."""
import os
import importlib
import sys
from unittest.mock import patch, MagicMock


def _reload_agent(env_dir):
    for mod in list(sys.modules):
        if mod in ('agent', 'config'):
            del sys.modules[mod]
    # Ensure env vars that affect config.py are current
    return importlib.import_module('agent')


def test_enrollment_writes_token_to_env(tmp_path, monkeypatch):
    env_file = tmp_path / '.env'
    env_file.write_text('SERVER_URL=http://127.0.0.1:3001\nAGENT_KEY=legacy-xyz\nCLIENT_ID=mac-01\n')
    # Set AGENT_TOKEN='' (not delenv) so dotenv won't inherit real ./client-agent/.env's value
    monkeypatch.setenv('AGENT_TOKEN', '')
    monkeypatch.setenv('SERVER_URL', 'http://127.0.0.1:3001')
    monkeypatch.setenv('AGENT_KEY', 'legacy-xyz')
    monkeypatch.setenv('CLIENT_ID', 'mac-01')

    with patch('requests.post') as mock_post:
        mock_post.return_value = MagicMock(status_code=200,
                                           json=lambda: {'token': 'a' * 64, 'clientId': 'mac-01'})
        agent = _reload_agent(tmp_path)
        import config
        # Redirect enroll_if_needed's .env write target to tmp_path so we don't clobber the real dev .env
        monkeypatch.setattr(config, 'CONFIG_PATH', str(env_file), raising=False)
        result = agent.enroll_if_needed()
        assert result is True
        mock_post.assert_called_once()
        assert 'AGENT_TOKEN=' + 'a' * 64 in env_file.read_text()


def test_enrollment_writes_token_to_config_load_path(tmp_path, monkeypatch):
    """Regression: the token must be persisted to the SAME path config.py loads
    .env from, not next to the executable. On a frozen macOS .app (and a packaged
    Windows install) those diverge — sys.executable lives inside the bundle / in
    Program Files while config reads /usr/local/greyline-agent/.env (or
    C:\\ProgramData\\Greyline\\.env). The old code wrote next to the exe, so the
    token was never read back and the agent re-enrolled on every restart."""
    # config loads .env from here...
    config_dir = tmp_path / 'config_dir'
    config_dir.mkdir()
    config_env = config_dir / '.env'
    config_env.write_text('SERVER_URL=http://127.0.0.1:3001\nAGENT_KEY=legacy-xyz\nCLIENT_ID=mac-01\n')
    # ...but the executable lives somewhere completely different.
    exe_dir = tmp_path / 'bundle' / 'Contents' / 'MacOS'
    exe_dir.mkdir(parents=True)

    monkeypatch.setenv('AGENT_TOKEN', '')
    monkeypatch.setenv('SERVER_URL', 'http://127.0.0.1:3001')
    monkeypatch.setenv('AGENT_KEY', 'legacy-xyz')
    monkeypatch.setenv('CLIENT_ID', 'mac-01')

    with patch('requests.post') as mock_post:
        mock_post.return_value = MagicMock(status_code=200,
                                           json=lambda: {'token': 'a' * 64, 'clientId': 'mac-01'})
        agent = _reload_agent(tmp_path)
        import config
        monkeypatch.setattr(config, 'CONFIG_PATH', str(config_env), raising=False)
        # Simulate the executable living away from the config dir.
        monkeypatch.setattr(agent, '__file__', str(exe_dir / 'agent.py'))
        result = agent.enroll_if_needed()
        assert result is True
        # Token must land where config will read it back...
        assert 'AGENT_TOKEN=' + 'a' * 64 in config_env.read_text()
        # ...and must NOT be orphaned next to the executable.
        assert not (exe_dir / '.env').exists()


def test_enrollment_skipped_when_token_already_present(tmp_path, monkeypatch):
    env_file = tmp_path / '.env'
    env_file.write_text('AGENT_TOKEN=' + 'b' * 64 + '\nCLIENT_ID=mac-01\nSERVER_URL=http://127.0.0.1:3001\nAGENT_KEY=legacy-xyz\n')
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv('AGENT_TOKEN', 'b' * 64)
    monkeypatch.setenv('SERVER_URL', 'http://127.0.0.1:3001')
    monkeypatch.setenv('AGENT_KEY', 'legacy-xyz')
    monkeypatch.setenv('CLIENT_ID', 'mac-01')

    with patch('requests.post') as mock_post:
        agent = _reload_agent(tmp_path)
        result = agent.enroll_if_needed()
        assert result is False
        mock_post.assert_not_called()
