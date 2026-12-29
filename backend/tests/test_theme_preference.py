"""The theme a person chose is the account's: the same on every device."""
from __future__ import annotations

import httpx
import pytest

OWN = {
    "accent": "#3a7bd5",
    "light": {"back": "#ffffff", "panel": "#f4f6fa"},
    "dark": {"back": "#101418", "panel": "#181d24"},
}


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


def _auth(user) -> dict[str, str]:
    from app.auth.utils import create_access_token

    return {"Authorization": f"Bearer {create_access_token(user.id, token_version=user.token_version)}"}


async def _choose(client, user, **what):
    return await client.patch("/api/auth/me/preferences", headers=_auth(user), json=what)


async def test_the_theme_is_kept_with_the_account(user, client):
    r = await _choose(client, user, theme_mode="system", theme_colours={"name": "own", "own": OWN})
    assert r.status_code == 200, r.text
    r = await _choose(client, user, theme_colours={"name": "ocean", "own": OWN})
    assert r.status_code == 200, r.text
    mine = (await client.get("/api/auth/me", headers=_auth(user))).json()["settings"]
    assert mine["theme_mode"] == "system"
    assert mine["theme_colours"] == {"name": "ocean", "own": OWN}


@pytest.mark.parametrize(
    "what",
    [
        {"theme_mode": "blue"},
        {"theme_colours": {"name": "Ocean; }"}},
        {"theme_colours": {"name": "own", "own": {**OWN, "accent": "red"}}},
        {"theme_colours": {"name": "own", "own": {**OWN, "accent": "#3a7bd5\n"}}},
        {"theme_colours": {"name": "own", "own": {**OWN, "more": "#000000"}}},
    ],
)
async def test_only_colours_are_taken(user, client, what):
    assert (await _choose(client, user, **what)).status_code == 422


async def test_changes_at_the_same_moment_are_all_kept(user, client):
    """Each one reads the settings, adds its own and writes them back."""
    import asyncio

    changes = [{"theme_mode": "dark"}, {"nav_app_icons": "line"}, {"dock_names": False}, {"nav_apps": ["today", "rooms"]}, {"theme_colours": {"name": "ocean"}}]
    replies = await asyncio.gather(*(_choose(client, user, **c) for c in changes))
    assert [r.status_code for r in replies] == [200] * len(changes)
    me = (await client.get("/api/auth/me", headers=_auth(user))).json()["settings"]
    assert (me["theme_mode"], me["nav_app_icons"], me["dock_names"], me["nav_apps"], me["theme_colours"]["name"]) == ("dark", "line", False, ["today", "rooms"], "ocean")
