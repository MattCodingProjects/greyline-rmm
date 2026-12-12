"""Tests for the device-identity (.agent_id) resolver + ProgramData migration."""
import config


def test_id_created_when_none_exist(tmp_path):
    target = tmp_path / "pd" / ".agent_id"
    got = config._load_or_create_id(id_file=str(target), legacy_id_file=None)
    assert len(got) == 36  # uuid4 string form
    assert target.read_text().strip() == got


def test_id_read_from_target_when_present(tmp_path):
    target = tmp_path / "pd" / ".agent_id"
    target.parent.mkdir()
    target.write_text("c-target-id")
    got = config._load_or_create_id(id_file=str(target), legacy_id_file=None)
    assert got == "c-target-id"


def test_id_migrates_from_legacy_when_target_absent(tmp_path):
    legacy = tmp_path / "exe" / ".agent_id"
    legacy.parent.mkdir()
    legacy.write_text("c-legacy-id")
    target = tmp_path / "pd" / ".agent_id"
    got = config._load_or_create_id(id_file=str(target), legacy_id_file=str(legacy))
    assert got == "c-legacy-id"                       # identity preserved
    assert target.read_text().strip() == "c-legacy-id"  # and copied forward


def test_id_prefers_target_over_legacy(tmp_path):
    target = tmp_path / "pd" / ".agent_id"
    target.parent.mkdir()
    target.write_text("c-target-id")
    legacy = tmp_path / "exe" / ".agent_id"
    legacy.parent.mkdir()
    legacy.write_text("c-legacy-id")
    got = config._load_or_create_id(id_file=str(target), legacy_id_file=str(legacy))
    assert got == "c-target-id"


def test_id_falls_back_to_legacy_when_copy_fails(tmp_path, monkeypatch):
    legacy = tmp_path / "exe" / ".agent_id"
    legacy.parent.mkdir()
    legacy.write_text("c-legacy-id")
    target = tmp_path / "pd" / ".agent_id"

    def boom(*a, **k):
        raise OSError("copy failed")
    monkeypatch.setattr("config.shutil.copy2", boom)

    got = config._load_or_create_id(id_file=str(target), legacy_id_file=str(legacy))
    assert got == "c-legacy-id"      # identity preserved despite copy failure
    assert not target.exists()        # nothing written to target
