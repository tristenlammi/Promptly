"""The public sign-in probe names where the SSO button sends the browser
(scheme, host, port; nothing else). Promptly for desktop reads it: that is
the one other site its window may visit."""
from __future__ import annotations

import httpx
import pytest


@pytest.fixture
async def client(db):
    from app import rate_limit
    from app.main import app

    rate_limit._settings.RATE_LIMIT_ENABLED = False
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            yield c
    finally:
        rate_limit._settings.RATE_LIMIT_ENABLED = True


@pytest.mark.parametrize(
    ("url", "origin"),
    [
        ("https://login.example.com/application/o/authorize/", "https://login.example.com"),
        ("https://LOGIN.example.com:443/authorize?x=1#y", "https://login.example.com"),
        ("https://login.example.com:8443/authorize", "https://login.example.com:8443"),
        ("http://127.0.0.1:9000/authorize", "http://127.0.0.1:9000"),
        ("https://[::1]:9443/authorize", "https://[::1]:9443"),
        ("https://sam:pw@login.example.com/authorize", None),
        ("javascript:alert(1)", None),
        ("file:///c:/windows/win.ini", None),
        ("ftp://login.example.com/x", None),
        ("https:///authorize", None),
        ("https://login.example.com:notaport/x", None),
        ("", None),
    ],
)
def test_only_a_plain_web_origin_is_named(url, origin):
    from app.auth.oidc import origin_of

    assert origin_of(url) == origin


def _cfg(issuer: str = "https://idp.example.com/realms/home"):
    from app.auth.oidc import OidcConfig

    return OidcConfig(issuer=issuer, client_id="cid", client_secret="sec", scopes="openid email", button_label="Sign in with Home")


def _use(monkeypatch, cfg, discover):
    from app.auth import oidc
    from app.auth import router as auth_router

    async def load(_db):
        return cfg

    monkeypatch.setattr(auth_router, "load_oidc_config", load)
    monkeypatch.setattr(oidc, "_discover", discover)
    oidc._origin_failed.clear()


async def test_sso_off_names_nothing(client, monkeypatch):
    async def never(_issuer):
        raise AssertionError("the provider isn't asked when SSO is off")

    _use(monkeypatch, None, never)

    assert (await client.get("/api/auth/sso-status")).json() == {"enabled": False, "button_label": None, "provider_origin": None}


async def test_the_probe_names_the_origin_and_nothing_more(client, monkeypatch):
    async def discover(_issuer):
        return {"authorization_endpoint": "https://login.example.com:8443/authorize/secret-path?tenant=home", "issuer": "x", "token_endpoint": "x", "jwks_uri": "x"}

    _use(monkeypatch, _cfg(), discover)

    body = (await client.get("/api/auth/sso-status")).json()

    assert body == {"enabled": True, "button_label": "Sign in with Home", "provider_origin": "https://login.example.com:8443"}
    text = str(body)
    for secret in ("cid", "sec", "secret-path", "tenant", "realms"):
        assert secret not in text


async def test_a_provider_that_does_not_answer_is_not_asked_again_at_once(client, monkeypatch):
    from app.auth.oidc import OidcError

    asked = []

    async def down(issuer):
        asked.append(issuer)
        raise OidcError("no answer")

    _use(monkeypatch, _cfg("https://down.example.com"), down)

    for _ in range(3):
        body = (await client.get("/api/auth/sso-status")).json()
        # Still a sign-in page with its button: the press says what's wrong.
        assert body["enabled"] is True and body["provider_origin"] is None
    assert len(asked) == 1
