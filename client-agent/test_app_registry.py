import pytest
from app_registry import APP_REGISTRY, get_app, KnownApp


REQUIRED_OS_KEYS = ("darwin", "win32")
REQUIRED_PER_OS = ("process_name", "launch_path", "cache_paths", "package_manager")


def test_registry_is_non_empty():
    assert len(APP_REGISTRY) >= 8, "Wave 1 ships with at least 8 apps"


@pytest.mark.parametrize("key", list(APP_REGISTRY.keys()))
def test_every_entry_has_display_name(key):
    assert getattr(APP_REGISTRY[key], "display_name", ""), f"{key} missing display_name"


@pytest.mark.parametrize("key", list(APP_REGISTRY.keys()))
@pytest.mark.parametrize("os_key", REQUIRED_OS_KEYS)
def test_every_entry_covers_both_oses(key, os_key):
    for field in REQUIRED_PER_OS:
        v = getattr(APP_REGISTRY[key], field, {}).get(os_key)
        assert v, f"{key}.{field}.{os_key} is missing or empty"


def test_get_app_returns_typed_known_app():
    a = get_app("chrome")
    assert isinstance(a, KnownApp)
    assert a.key == "chrome"


def test_get_app_raises_on_unknown():
    with pytest.raises(KeyError):
        get_app("definitely-not-a-real-app")
