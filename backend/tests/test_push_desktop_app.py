"""Promptly for desktop's notifications. The app's window can't use web push,
so its device row has no push address: what would have been pushed waits on
a short list and the app's page collects it. Same row otherwise: it has the
device switch, and only its owner can collect from it."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import select

PHONE = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36"


@pytest.fixture
async def client(db, monkeypatch):
    from app import rate_limit
    from app.main import app
    from app.notifications import router as r

    # An empty list answers after a second here, not twenty-five.
    monkeypatch.setattr(r, "DESKTOP_WAIT_SECONDS", 1)
    rate_limit._settings.RATE_LIMIT_ENABLED = False
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            yield c
    finally:
        rate_limit._settings.RATE_LIMIT_ENABLED = True


def H(u) -> dict:
    from app.auth.utils import create_access_token

    return {"Authorization": f"Bearer {create_access_token(u.id, token_version=u.token_version)}"}


@pytest.fixture
def sent(monkeypatch):
    """The endpoint of every push that reached the (fake) push service."""
    import app.notifications.dispatch as d

    out: list[str] = []

    def fake_send_one(**kw):
        json.loads(kw["payload_json"])
        out.append(kw["endpoint"])

    async def fake_vapid(db):
        return ("test-key", "mailto:test@example.com")

    monkeypatch.setattr(d, "_send_one", fake_send_one)
    monkeypatch.setattr(d, "_vapid", fake_vapid)
    return out


async def mk_user(db, name: str):
    from app.auth.models import User

    u = User(email=f"{name}-{uuid.uuid4().hex[:6]}@example.com", username=f"{name}{uuid.uuid4().hex[:4]}",
             password_hash="x", role="user", settings={})
    db.add(u)
    await db.commit()
    await db.refresh(u)
    return u


def new_device() -> str:
    return uuid.uuid4().hex


async def turn_on(client, user, device: str) -> dict:
    r = await client.post("/api/notifications/desktop", headers=H(user), json={"device": device})
    assert r.status_code == 201, r.text
    return r.json()


async def collect(client, user, device: str, after: str | None = None):
    body = {"device": device} if after is None else {"device": device, "after": after}
    return await client.post("/api/notifications/desktop/next", headers=H(user), json=body)


async def start(client, user, device: str) -> str:
    """A page's first ask: nothing yet, and where to carry on from."""
    r = await collect(client, user, device)
    assert r.status_code == 200 and r.json()["items"] == []
    return r.json()["cursor"]


async def test_turning_it_on_makes_a_device_that_is_on(client, db):
    u = await mk_user(db, "ann")
    device = new_device()
    row = await turn_on(client, u, device)

    assert row["desktop"] is True and row["enabled"] is True
    assert row["mobile"] is False and row["app"] is False
    assert "endpoint" not in row

    listed = (await client.get("/api/notifications/subscriptions", headers=H(u))).json()
    assert [d["id"] for d in listed] == [row["id"]]


async def test_it_is_called_after_the_computer_it_is_on(client, db):
    u = await mk_user(db, "moe")
    at = {"Mac": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "Windows": "Mozilla/5.0 (Windows NT 10.0; Win64)"}
    for name, agent in at.items():
        r = await client.post(
            "/api/notifications/desktop", headers={**H(u), "User-Agent": agent}, json={"device": new_device()}
        )
        assert r.json()["label"] == f"Promptly for {name}"


async def test_doing_it_again_keeps_the_row_and_a_switch_its_owner_turned_off(client, db):
    u = await mk_user(db, "bea")
    device = new_device()
    row = await turn_on(client, u, device)
    off = await client.patch(f"/api/notifications/subscriptions/{row['id']}", headers=H(u), json={"enabled": False})
    assert off.status_code == 200 and off.json()["enabled"] is False

    again = await turn_on(client, u, device)

    assert again["id"] == row["id"] and again["enabled"] is False


@pytest.mark.parametrize("device", ["", "abc", "g" * 32, "A" * 32, "0" * 31, "0" * 33, "../" + "0" * 29])
async def test_only_a_real_id_is_taken(client, db, device):
    u = await mk_user(db, "cal")
    for path in ("/api/notifications/desktop", "/api/notifications/desktop/next"):
        r = await client.post(path, headers=H(u), json={"device": device})
        assert r.status_code in (400, 422), (path, r.text)


async def test_the_ordinary_way_in_does_not_take_a_desktop_address(client, db):
    u = await mk_user(db, "dee")
    r = await client.post(
        "/api/notifications/subscriptions",
        headers=H(u),
        json={"endpoint": "promptly-desktop:" + new_device(), "keys": {"p256dh": "k", "auth": "a"}},
    )
    assert r.status_code == 400


async def test_what_is_sent_waits_for_the_app_and_never_goes_to_a_push_service(client, db, sent):
    from app.notifications.dispatch import send_test_push

    u = await mk_user(db, "eve")
    device = new_device()
    await turn_on(client, u, device)
    phone = await client.post(
        "/api/notifications/subscriptions",
        headers=H(u),
        json={"endpoint": "https://push.invalid/phone", "keys": {"p256dh": "k", "auth": "a"}, "user_agent": PHONE},
    )
    assert phone.status_code == 201

    cursor = await start(client, u, device)

    outcome = await send_test_push(u.id)

    assert sent == ["https://push.invalid/phone"]
    assert outcome["delivered"] == 2 and outcome["failed"] == 0

    got = await collect(client, u, device, cursor)
    assert got.status_code == 200
    items = got.json()["items"]
    assert len(items) == 1
    assert items[0]["title"] == "Promptly" and items[0]["category"] == "test"
    assert items[0]["url"] == "/settings/notifications"
    assert abs(items[0]["at"] - datetime.now(timezone.utc).timestamp()) < 30

    # Carrying on from there: waits, then says nothing.
    after = got.json()["cursor"]
    assert after != cursor
    assert (await collect(client, u, device, after)).json() == {"items": [], "cursor": after}
    # A page that starts fresh only gets what is sent from then on.
    assert (await collect(client, u, device)).json()["items"] == []


async def test_a_wait_left_behind_by_a_reloaded_page_takes_nothing_away(client, db, sent):
    import asyncio

    from app.notifications.dispatch import send_test_push

    u = await mk_user(db, "kim")
    device = new_device()
    await turn_on(client, u, device)
    cursor = await start(client, u, device)

    # The old page's ask is still waiting on the server when the new page asks too.
    left_behind = asyncio.create_task(collect(client, u, device, cursor))
    await asyncio.sleep(0.2)
    await send_test_push(u.id)

    assert len((await left_behind).json()["items"]) == 1
    assert len((await collect(client, u, device, cursor)).json()["items"]) == 1


@pytest.mark.parametrize("after", ["", "abc", "1-", "-1", "1-2-3", "$", "1-2; DEL x", "9" * 21 + "-0"])
async def test_only_a_real_place_to_carry_on_from_is_taken(client, db, after):
    u = await mk_user(db, "lee")
    device = new_device()
    await turn_on(client, u, device)
    assert (await collect(client, u, device, after)).status_code == 422


async def test_switched_off_means_nothing_waits(client, db, sent):
    from app.notifications.dispatch import send_test_push

    u = await mk_user(db, "fay")
    device = new_device()
    row = await turn_on(client, u, device)
    await client.patch(f"/api/notifications/subscriptions/{row['id']}", headers=H(u), json={"enabled": False})

    outcome = await send_test_push(u.id)

    assert outcome["delivered"] == 0 and sent == []
    assert (await collect(client, u, device, "0-0")).json() == {"items": [], "cursor": "0-0"}


async def test_only_its_owner_collects_and_an_app_that_was_never_turned_on_is_told_so(client, db, sent):
    from app.notifications.dispatch import send_test_push

    owner = await mk_user(db, "gus")
    other = await mk_user(db, "hal")
    device = new_device()
    await turn_on(client, owner, device)
    await send_test_push(owner.id)

    # Someone else who knows the id gets nothing, and takes nothing.
    assert (await collect(client, other, device)).status_code == 404
    assert (await collect(client, owner, new_device())).status_code == 404
    assert (await client.post("/api/notifications/desktop/next", json={"device": device})).status_code == 401
    assert len((await collect(client, owner, device, "0-0")).json()["items"]) == 1


async def test_removed_from_the_device_list_the_app_is_told_to_stop(client, db):
    u = await mk_user(db, "ivy")
    device = new_device()
    row = await turn_on(client, u, device)
    gone = await client.delete(f"/api/notifications/subscriptions/{row['id']}", headers=H(u))
    assert gone.status_code == 204

    assert (await collect(client, u, device)).status_code == 404


async def test_an_app_that_has_not_asked_in_months_is_dropped(client, db, sent):
    from app.notifications.dispatch import send_test_push
    from app.notifications.models import PushSubscription

    u = await mk_user(db, "jon")
    device = new_device()
    row = await turn_on(client, u, device)
    mine = (await db.execute(select(PushSubscription).where(PushSubscription.id == uuid.UUID(row["id"])))).scalar_one()
    mine.last_used_at = datetime.now(timezone.utc) - timedelta(days=90)
    await db.commit()

    outcome = await send_test_push(u.id)

    assert outcome["delivered"] == 0 and outcome["removed"] == 1
    assert (await client.get("/api/notifications/subscriptions", headers=H(u))).json() == []
