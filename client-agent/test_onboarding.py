import config
import onboarding


def test_normalize_phone_local_za():
    assert onboarding.normalize_phone("082 123 4567", "27") == "+27821234567"
    assert onboarding.normalize_phone("0821234567", "27") == "+27821234567"


def test_normalize_phone_keeps_existing_e164():
    assert onboarding.normalize_phone("+27821234567", "27") == "+27821234567"
    assert onboarding.normalize_phone("27821234567", "27") == "+27821234567"


def test_normalize_phone_strips_separators():
    assert onboarding.normalize_phone("(082) 123-4567", "27") == "+27821234567"


def test_mark_and_is_onboarded(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    env.write_text("SERVER_URL=https://x\n")
    monkeypatch.setattr(config, "CONFIG_PATH", str(env))
    assert onboarding.is_onboarded() is False
    onboarding.mark_onboarded(token="t" * 64, company="Acme", owner_name="Jane", owner_phone="+2782")
    text = env.read_text()
    assert "ONBOARDED=1" in text
    assert "AGENT_TOKEN=" + "t" * 64 in text
    assert onboarding.is_onboarded() is True
    assert "SERVER_URL=https://x" in text


class _Resp:
    def __init__(self, status, payload):
        self.status_code = status
        self._payload = payload
    def json(self):
        return self._payload


def test_onboard_success_persists_and_returns_ok(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    monkeypatch.setattr(config, "CONFIG_PATH", str(env))
    monkeypatch.setattr(config, "SERVER_URL", "https://monitor.test")
    monkeypatch.setattr(config, "BOOTSTRAP_KEY", "boot-key")
    monkeypatch.setattr(config, "CLIENT_ID", "c-jane")
    monkeypatch.setattr(config, "CLIENT_NAME", "JANE-PC")

    captured = {}
    def fake_post(url, json=None, timeout=None, verify=None):
        captured["url"] = url
        captured["json"] = json
        return _Resp(200, {"token": "z" * 64, "tenantId": "t-acme", "companyId": "co-1"})
    monkeypatch.setattr(onboarding.requests, "post", fake_post)

    result = onboarding.onboard(company="Acme Bank", name="Jane Smith", number="082 123 4567")
    assert result.ok is True
    assert result.identity_status == "complete"
    assert captured["url"] == "https://monitor.test/api/agents/onboard"
    assert captured["json"]["phone"] == "+27821234567"
    assert captured["json"]["bootstrapKey"] == "boot-key"
    assert onboarding.is_onboarded() is True


def test_onboard_pending_does_not_mark_onboarded(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    monkeypatch.setattr(config, "CONFIG_PATH", str(env))
    monkeypatch.setattr(config, "SERVER_URL", "https://monitor.test")
    monkeypatch.setattr(config, "CLIENT_ID", "c-jane")
    monkeypatch.setattr(onboarding.requests, "post",
                        lambda *a, **k: _Resp(200, {"token": "z" * 64, "identityStatus": "pending"}))
    result = onboarding.onboard(company="Acme", name="Jane", number="+2782")
    assert result.ok is False
    assert result.identity_status == "pending"
    assert onboarding.is_onboarded() is False


def test_onboard_http_error_returns_message(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    monkeypatch.setattr(config, "CONFIG_PATH", str(env))
    monkeypatch.setattr(config, "SERVER_URL", "https://monitor.test")
    monkeypatch.setattr(config, "CLIENT_ID", "c-jane")
    monkeypatch.setattr(onboarding.requests, "post", lambda *a, **k: _Resp(401, {"error": "invalid bootstrap key"}))
    result = onboarding.onboard(company="Acme", name="Jane", number="+2782")
    assert result.ok is False
    assert "bootstrap" in result.message.lower()


def test_fetch_company_names_returns_empty_on_error(monkeypatch):
    monkeypatch.setattr(config, "SERVER_URL", "https://monitor.test")
    def boom(*a, **k):
        raise RuntimeError("network down")
    monkeypatch.setattr(onboarding.requests, "get", boom)
    assert onboarding.fetch_company_names() == []


def test_fetch_company_names_returns_names_on_200(monkeypatch):
    monkeypatch.setattr(config, "SERVER_URL", "https://monitor.test")
    monkeypatch.setattr(config, "BOOTSTRAP_KEY", "boot-key")
    class _R:
        status_code = 200
        def json(self):
            return [{"id": "co-1", "name": "Acme Bank"}, {"id": "co-2", "name": "Beta Corp"}]
    monkeypatch.setattr(onboarding.requests, "get", lambda *a, **k: _R())
    assert onboarding.fetch_company_names() == ["Acme Bank", "Beta Corp"]


# ── _build_onboard_payload (pure payload builder) ───────────────────────────

def test_build_payload_code_path_has_code_omits_bootstrap_and_company(monkeypatch):
    monkeypatch.setattr(config, "CLIENT_ID", "c-test")
    monkeypatch.setattr(config, "CLIENT_NAME", "TEST-PC")
    payload = onboarding._build_onboard_payload(
        name="Sam", phone="+27821234567", enrollment_code="GRY-ABCD-EF12"
    )
    assert payload["enrollmentCode"] == "GRY-ABCD-EF12"
    assert "company" not in payload
    assert "bootstrapKey" not in payload
    assert payload["personName"] == "Sam"
    assert payload["phone"] == "+27821234567"
    assert payload["clientId"] == "c-test"


def test_build_payload_legacy_path_has_bootstrap_and_company(monkeypatch):
    monkeypatch.setattr(config, "CLIENT_ID", "c-test")
    monkeypatch.setattr(config, "CLIENT_NAME", "TEST-PC")
    monkeypatch.setattr(config, "BOOTSTRAP_KEY", "boot-key")
    payload = onboarding._build_onboard_payload(
        name="Jane", phone="+27821234567", company="Acme"
    )
    assert payload["bootstrapKey"] == "boot-key"
    assert payload["company"] == "Acme"
    assert "enrollmentCode" not in payload


def test_build_payload_omits_device_token_by_default(monkeypatch):
    monkeypatch.setattr(config, "CLIENT_ID", "c-test")
    monkeypatch.setattr(config, "CLIENT_NAME", "TEST-PC")
    monkeypatch.setattr(config, "BOOTSTRAP_KEY", "boot-key")
    payload = onboarding._build_onboard_payload(
        name="Jane", phone="+27821234567", company="Acme"
    )
    assert "deviceToken" not in payload


def test_build_payload_includes_device_token_on_retry(monkeypatch):
    monkeypatch.setattr(config, "CLIENT_ID", "c-test")
    monkeypatch.setattr(config, "CLIENT_NAME", "TEST-PC")
    monkeypatch.setattr(config, "BOOTSTRAP_KEY", "boot-key")
    payload = onboarding._build_onboard_payload(
        name="Jane", phone="+27821234567", company="Acme", prior_token="tok-abc"
    )
    assert payload["deviceToken"] == "tok-abc"


# ── onboard() code path end-to-end (unit) ───────────────────────────────────

def test_onboard_code_path_sends_code_omits_bootstrap(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    monkeypatch.setattr(config, "CONFIG_PATH", str(env))
    monkeypatch.setattr(config, "SERVER_URL", "https://monitor.test")
    monkeypatch.setattr(config, "CLIENT_ID", "c-dev")
    monkeypatch.setattr(config, "CLIENT_NAME", "DEV-PC")
    monkeypatch.setattr(config, "DEFAULT_COUNTRY_CODE", "27")

    captured = {}

    def fake_post(url, json=None, timeout=None, verify=None):
        captured["json"] = json
        return _Resp(200, {
            "token": "z" * 64,
            "tenantId": "t-co",
            "companyId": "co-1",
            "companyName": "Real Corp",
        })

    monkeypatch.setattr(onboarding.requests, "post", fake_post)

    result = onboarding.onboard(name="Sam", number="+27821234567", enrollment_code="GRY-ABCD-EF12")
    assert result.ok is True
    assert captured["json"]["enrollmentCode"] == "GRY-ABCD-EF12"
    assert "bootstrapKey" not in captured["json"]
    assert "company" not in captured["json"]
    # company stored from server's authoritative companyName
    assert "COMPANY=Real Corp" in env.read_text()


def test_onboard_code_path_falls_back_to_company_id_when_name_absent(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    monkeypatch.setattr(config, "CONFIG_PATH", str(env))
    monkeypatch.setattr(config, "SERVER_URL", "https://monitor.test")
    monkeypatch.setattr(config, "CLIENT_ID", "c-dev")
    monkeypatch.setattr(config, "CLIENT_NAME", "DEV-PC")
    monkeypatch.setattr(config, "DEFAULT_COUNTRY_CODE", "27")
    monkeypatch.setattr(onboarding.requests, "post",
                        lambda *a, **k: _Resp(200, {"token": "z" * 64, "companyId": "co-1"}))

    result = onboarding.onboard(name="Sam", number="+27821234567", enrollment_code="GRY-CODE")
    assert result.ok is True
    assert "COMPANY=co-1" in env.read_text()
