import sys
from unittest.mock import MagicMock
sys.modules.setdefault('psutil', MagicMock())
import pytest
import backup_agent as ba


def test_safe_target_accepts_disjoint_path():
    ba._assert_safe_target('/var/tmp/greyline-restore/ab12cd', ['/Users/data', '/srv/db'])  # no raise


def test_rejects_target_equal_to_source():
    with pytest.raises(ValueError):
        ba._assert_safe_target('/Users/data', ['/Users/data'])


def test_rejects_target_inside_source():
    with pytest.raises(ValueError):
        ba._assert_safe_target('/Users/data/restore', ['/Users/data'])


def test_rejects_target_ancestor_of_source():
    with pytest.raises(ValueError):
        ba._assert_safe_target('/Users', ['/Users/data'])


def test_restore_target_uses_profile_root_and_snapshot_id():
    t = ba._restore_target({'restoreRoot': '/restores'}, 'ab12cd')
    assert t == ba.os.path.join('/restores', 'ab12cd')


def test_restore_target_falls_back_to_default_root():
    t = ba._restore_target({}, 'latest')
    assert t.endswith(ba.os.path.join('', 'latest')) and ba._default_restore_root() in t


def test_safe_target_does_not_reject_sibling_prefix():
    # /Users/database must NOT be rejected just because /Users/data is a source path
    ba._assert_safe_target('/Users/database', ['/Users/data'])  # must not raise
