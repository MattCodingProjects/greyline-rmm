"""Device onboarding logic for the Greyline agent first-run setup.

Kept free of any GUI imports so it can be unit-tested headless. The Tkinter
layer (onboarding_gui.py) only calls these functions.
"""
import os
import pathlib
import requests
from dataclasses import dataclass
from typing import Optional
import config


def normalize_phone(raw: str, default_country: str = "27") -> str:
    """Normalize a typed number to E.164.

    - keeps an existing leading '+'
    - a leading '0' is treated as a national trunk prefix and replaced with the
      country code (e.g. ZA '082...' -> '+2782...')
    - a number already starting with the country code gets a '+' prepended
    """
    digits = "".join(ch for ch in raw.strip() if ch.isdigit() or ch == "+")
    if digits.startswith("+"):
        return digits
    if digits.startswith("0"):
        return "+" + default_country + digits[1:]
    if digits.startswith(default_country):
        return "+" + digits
    return "+" + default_country + digits


def _read_env_lines() -> list[str]:
    p = pathlib.Path(config.CONFIG_PATH)
    return p.read_text().splitlines() if p.exists() else []


def _write_env_kv(updates: dict) -> None:
    """Idempotently upsert KEY=VALUE pairs into the config .env."""
    p = pathlib.Path(config.CONFIG_PATH)
    lines = _read_env_lines()
    keys = set(updates)
    kept = [ln for ln in lines if ln.split("=", 1)[0] not in keys]
    kept += [f"{k}={v}" for k, v in updates.items()]
    p.write_text("\n".join(kept) + "\n")


def is_onboarded() -> bool:
    """True if the ONBOARDED marker is present in the config .env."""
    for ln in _read_env_lines():
        if ln.strip() == "ONBOARDED=1":
            return True
    return False


def mark_onboarded(*, token: str, company: str, owner_name: str, owner_phone: str) -> None:
    """Persist the agent token, owner details, and the ONBOARDED marker.

    Called ONLY after a fully successful onboard (device token + PSR identity).
    """
    _write_env_kv({
        "AGENT_TOKEN": token,
        "COMPANY": company,
        "OWNER_NAME": owner_name,
        "OWNER_PHONE": owner_phone,
        "ONBOARDED": "1",
    })
    os.environ["AGENT_TOKEN"] = token
    config.AGENT_TOKEN = token
    config.ONBOARDED = True


@dataclass
class OnboardResult:
    ok: bool
    identity_status: str = "complete"   # "complete" | "pending" | "error"
    message: str = ""
    token: str = ""
    tenant_id: str = ""
    company_name: str = ""  # set on success; GUI can display it


def _verify_tls() -> bool:
    return not (config.SERVER_URL.startswith("http://localhost") or config.SERVER_URL.startswith("http://127."))


def _os_name() -> str:
    import sys
    return sys.platform


def _build_onboard_payload(
    *,
    name: str,
    phone: str,
    company: Optional[str] = None,
    enrollment_code: Optional[str] = None,
    prior_token: Optional[str] = None,
) -> dict:
    """Pure payload constructor — no I/O, testable anywhere.

    Code path (enrollment_code set): server derives the company from the code,
    so bootstrapKey and company are omitted from the payload.
    Legacy path (enrollment_code is None): bootstrapKey and company are required.

    prior_token: on a PSR-pending retry the monitor's within-company anti-hijack
    guard treats an owner (name/phone) change as a takeover unless the caller
    proves possession of the device's current token. The pending response hands
    back that token, so replaying it here lets the operator correct a mistyped
    number on retry; omitting it (same-owner retry) is unaffected.
    """
    base: dict = {
        "clientId": config.CLIENT_ID,
        "personName": name.strip(),
        "phone": phone,
        "clientName": config.CLIENT_NAME,
        "os": _os_name(),
    }
    if prior_token:
        base["deviceToken"] = prior_token
    if enrollment_code is not None:
        return {**base, "enrollmentCode": enrollment_code}
    return {**base, "bootstrapKey": config.BOOTSTRAP_KEY, "company": (company or "").strip()}


def onboard(
    *,
    name: str,
    number: str,
    enrollment_code: Optional[str] = None,
    company: Optional[str] = None,
    prior_token: Optional[str] = None,
) -> OnboardResult:
    """Send the onboarding request to the monitor and, on full success, persist
    the token + ONBOARDED marker. Returns an OnboardResult the GUI renders.

    Pass enrollment_code for code-based onboarding (no bootstrapKey needed).
    Pass company for the legacy bootstrap-key path.
    Pass prior_token (the token from a prior PSR-pending response) to authorize an
    owner-detail correction on retry — see _build_onboard_payload.
    """
    phone = normalize_phone(number, config.DEFAULT_COUNTRY_CODE)
    payload = _build_onboard_payload(
        name=name, phone=phone, company=company, enrollment_code=enrollment_code,
        prior_token=prior_token,
    )
    try:
        r = requests.post(f"{config.SERVER_URL.rstrip('/')}/api/agents/onboard",
                          json=payload, timeout=15, verify=_verify_tls())
    except Exception as e:
        return OnboardResult(ok=False, identity_status="error",
                             message=f"Couldn't reach Greyline — check the connection and retry. ({e})")
    if r.status_code != 200:
        try:
            body_err = r.json()
            detail = body_err.get("error") or body_err.get("detail") or ""
        except Exception:
            detail = ""
        return OnboardResult(ok=False, identity_status="error",
                             message=detail or f"Onboarding failed (HTTP {r.status_code}).")
    body = r.json()
    token = body.get("token", "")
    if body.get("identityStatus") == "pending":
        return OnboardResult(ok=False, identity_status="pending", token=token,
                             message="Device connected. Finishing phone registration — please retry.")
    # Code path: company is authoritative from server (the code owns it).
    # Legacy path: use the company name as submitted.
    if enrollment_code is not None:
        company_stored = body.get("companyName") or body.get("companyId") or ""
    else:
        company_stored = (company or "").strip()
    mark_onboarded(token=token, company=company_stored, owner_name=name.strip(), owner_phone=phone)
    return OnboardResult(ok=True, identity_status="complete", token=token,
                         tenant_id=body.get("tenantId", ""), company_name=company_stored)


def fetch_company_names() -> list[str]:
    """Best-effort fetch of existing company names for autocomplete. Returns []
    on any error (autocomplete is a convenience, never blocks onboarding)."""
    try:
        r = requests.get(f"{config.SERVER_URL.rstrip('/')}/api/agents/companies",
                         headers={"x-agent-key": config.BOOTSTRAP_KEY}, timeout=8, verify=_verify_tls())
        if r.status_code == 200:
            return [c["name"] for c in r.json()]
    except Exception:
        pass
    return []
