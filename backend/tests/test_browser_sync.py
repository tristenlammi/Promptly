"""Tabs between a person's own devices (app/browser_sync, app/docs/browser-sync.md).

The server only ever holds blobs, so these use random bytes. What's checked is who can write
and read what, that a locked vault is no obstacle and a missing device is, that two computers
can't write over each other, the limits, and that nothing told to anyone names a page.
"""
from __future__ import annotations

import asyncio
import json
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import func, select, update

from app.browser_sync import router as bs
from app.browser_sync.models import BrowserSyncDevice, BrowserSyncRecord, BrowserSyncState
from tests.test_passwords import b64, bearer, client, connect_device, make_user, setup_vault, unb64  # noqa: F401
from tests.test_passwords_live import Socket, fake_redis  # noqa: F401

API = "/api/browser-sync"
INSTALL = "0123456789ab"


def blob(n: int = 286) -> str:
    return b64(os.urandom(n))


class Device:
    """What a device holds while its vault is locked: its token, and nothing else."""

    def __init__(self, d: dict) -> None:
        self.id = str(d["device_id"])
        self.h = {"Authorization": f"Bearer {d['token']}"}
        self.token = d["token"]


async def device(client, user, name="Kitchen PC", platform="chromium", kind: str | None = "computer", **me) -> Device:
    d = Device(await connect_device(client, user, platform=platform, name=name))
    if kind:
        r = await client.put(f"{API}/me", headers=d.h, json={"kind": kind, **me})
        assert r.status_code == 204, r.text
    return d


async def look(client, d: Device, since: int = 0) -> dict:
    r = await client.get(f"{API}?since={since}", headers=d.h)
    assert r.status_code == 200, r.text
    return r.json()


async def send(client, a: Device, b: Device, **kw):
    return await client.post(f"{API}/sent", headers=a.h, json={"id": str(uuid.uuid4()), "target": b.id, "blob": blob(), **kw})


async def test_a_tab_sent_with_every_vault_locked(client, db):
    u = await make_user(db)
    a, b, c = await device(client, u), await device(client, u, "Laptop"), await device(client, u, "Study")
    sent = blob()
    rid = str(uuid.uuid4())
    assert (await send(client, a, b, id=rid, blob=sent)).status_code == 200
    # The same one again, as after a lost answer, is one tab.
    again = await send(client, a, b, id=rid, blob=sent)
    assert again.status_code == 200 and again.json()["rev"] == again.json()["before"]

    got = await look(client, b)
    assert [(x["id"], unb64(x["blob"])) for x in got["sent"]] == [(rid, unb64(sent))] and got["more"] is False
    assert (await look(client, a))["sent"] == [] and (await look(client, c))["sent"] == []
    # Only the one it was for can thank for it.
    assert (await client.delete(f"{API}/sent/{rid}", headers=c.h)).status_code == 204
    assert len((await look(client, b))["sent"]) == 1
    assert (await client.delete(f"{API}/sent/{rid}", headers=b.h)).status_code == 204
    assert (await look(client, b))["sent"] == []


async def test_devices_are_the_vaults_own_and_can_be_renamed(client, db):
    u = await make_user(db)
    a = await device(client, u)
    phone = await device(client, u, "Pixel", platform="android", kind="phone", install=INSTALL)
    old = await device(client, u, "Firefox extension on Linux", platform="firefox", kind=None)
    seen = {x["name"]: x for x in (await look(client, a))["devices"]}
    assert set(seen) == {"Kitchen PC", "Pixel", "Firefox extension on Linux"}
    assert seen["Kitchen PC"]["current"] and seen["Kitchen PC"]["kind"] == "computer" and seen["Kitchen PC"]["ready"]
    assert seen["Pixel"]["kind"] == "phone" and not seen["Pixel"]["current"]
    assert seen["Firefox extension on Linux"]["ready"] is False and seen["Firefox extension on Linux"]["kind"] == "browser"
    # One that has never said it takes tabs this way is reached the older way.
    r = await send(client, a, old)
    assert r.status_code == 409 and r.json()["detail"] == "older_device"

    r = await client.patch(f"{API}/devices/{phone.id}", headers=a.h, json={"name": "  My\n phone "})
    assert r.status_code == 204
    names = [x["name"] for x in (await client.get("/api/passwords/devices", headers=bearer(u))).json()]
    assert "My phone" in names and "Pixel" not in names
    for bad in ("", " \n ", "x" * 61):
        assert (await client.patch(f"{API}/devices/{phone.id}", headers=a.h, json={"name": bad})).status_code == 422
    # Signed in on the web, the names can be changed too, but no blob is given.
    assert (await client.patch(f"{API}/devices/{phone.id}", headers=bearer(u), json={"name": "Phone"})).status_code == 204
    assert (await client.get(API, headers=bearer(u))).status_code == 403


async def test_other_people_see_and_touch_nothing(client, db):
    a = await device(client, await make_user(db))
    x = await device(client, await make_user(db), "Theirs")
    assert (await send(client, x, a)).status_code == 404
    assert (await client.patch(f"{API}/devices/{a.id}", headers=x.h, json={"name": "Mine"})).status_code == 404
    rid = str(uuid.uuid4())
    b = await device(client, await _owner(db, a), "Laptop")
    assert (await send(client, a, b, id=rid)).status_code == 200
    # An id that is taken says so, and changes nothing.
    y = await device(client, await _owner(db, x), "Theirs too")
    assert (await send(client, x, y, id=rid)).status_code == 409
    assert (await client.delete(f"{API}/sent/{rid}", headers=x.h)).status_code == 204
    assert len((await look(client, b))["sent"]) == 1
    assert [d["name"] for d in (await look(client, x))["devices"]] == ["Theirs", "Theirs too"]
    for h in ({}, {"Authorization": "Bearer pwd_nope"}):
        assert (await client.get(API, headers=h)).status_code == 401


async def _owner(db, d: Device):
    from app.auth.models import User
    from app.passwords.models import PwDevice

    row = await db.get(PwDevice, uuid.UUID(d.id))
    return await db.get(User, row.user_id)


async def test_open_tabs_are_written_by_their_own_device_only(client, db):
    u = await make_user(db)
    a, b = await device(client, u), await device(client, u, "Laptop")
    mine = blob(1000)
    r = await client.put(f"{API}/open", headers=a.h, json={"blob": mine})
    assert r.status_code == 200 and r.json()["rev"] == r.json()["before"] + 1
    got = (await client.get(f"{API}/open", headers=b.h)).json()["open"]
    assert [(x["device"], unb64(x["blob"])) for x in got] == [(a.id, unb64(mine))]
    assert (await client.get(f"{API}/open", headers=a.h)).json()["open"] == []


async def test_two_computers_cant_write_over_each_other(client, db):
    u = await make_user(db)
    a, b = await device(client, u, shares=True), await device(client, u, "Laptop", shares=True)
    first, second = blob(), blob()
    r = await client.put(f"{API}/shared/tabs", headers=a.h, json={"base": 0, "blob": first})
    assert r.status_code == 200
    rev = r.json()["rev"]
    # B started from nothing as well: it has to look, merge and come back.
    r = await client.put(f"{API}/shared/tabs", headers=b.h, json={"base": 0, "blob": second})
    assert r.status_code == 409 and r.json()["detail"] == "moved_on"
    got = await look(client, b)
    assert got["parts"] == {"tabs": rev}
    assert [(x["part"], x["rev"], unb64(x["blob"])) for x in got["shared"]] == [("tabs", rev, unb64(first))]
    r = await client.put(f"{API}/shared/tabs", headers=b.h, json={"base": rev, "blob": second})
    assert r.status_code == 200
    # What it knows isn't sent again.
    now = await look(client, b, since=r.json()["rev"])
    assert now["shared"] == [] and now["parts"] == {"tabs": r.json()["rev"]}
    assert (await client.put(f"{API}/shared/other", headers=b.h, json={"base": 0, "blob": second})).status_code == 404


async def test_two_writes_at_the_same_moment_have_one_winner(client, db):
    u = await make_user(db)
    a, b = await device(client, u, shares=True), await device(client, u, "Laptop", shares=True)
    got = await asyncio.gather(*(client.put(f"{API}/shared/tabs", headers=d.h, json={"base": 0, "blob": blob()}) for d in (a, b)))
    assert sorted(r.status_code for r in got) == [200, 409]


async def test_turning_it_off_and_taking_the_copy_along(client, db):
    u = await make_user(db)
    a, b = await device(client, u, shares=True), await device(client, u, "Laptop", shares=True)
    for d in (a, b):
        assert (await client.put(f"{API}/open", headers=d.h, json={"blob": blob()})).status_code == 200
    r = await client.put(f"{API}/shared/tabs", headers=a.h, json={"base": 0, "blob": blob()})
    rev = r.json()["rev"]
    assert (await client.delete(f"{API}/mine", headers=a.h)).status_code == 204
    # B still keeps in step, so what they shared stays, and A's own list is gone.
    assert (await look(client, b))["parts"] == {"tabs": rev}
    assert (await client.get(f"{API}/open", headers=b.h)).json()["open"] == []
    # A write that was still on its way doesn't bring it back.
    r = await client.put(f"{API}/shared/tabs", headers=a.h, json={"base": rev, "blob": blob()})
    assert r.status_code == 403 and r.json()["detail"] == "not_sharing"
    # The last one out takes everything; what was sent is another matter.
    assert (await send(client, a, b)).status_code == 200
    assert (await client.delete(f"{API}/mine", headers=b.h)).status_code == 204
    got = await look(client, b)
    assert got["parts"] == {} and len(got["sent"]) == 1


async def test_a_removed_device_is_out_and_its_tabs_with_it(client, db):
    u = await make_user(db)
    a, b = await device(client, u, shares=True), await device(client, u, "Laptop", shares=True)
    await client.put(f"{API}/shared/tabs", headers=a.h, json={"base": 0, "blob": blob()})
    await client.put(f"{API}/open", headers=a.h, json={"blob": blob()})
    assert (await send(client, b, a)).status_code == 200
    # Another device can't throw it out; the person can, signed in.
    assert (await client.delete(f"/api/passwords/devices/{a.id}", headers=b.h)).status_code == 403
    assert (await client.delete(f"/api/passwords/devices/{a.id}", headers=bearer(u))).status_code == 204
    assert (await client.get(API, headers=a.h)).status_code == 401
    assert [d["name"] for d in (await look(client, b))["devices"]] == ["Laptop"]
    assert (await client.get(f"{API}/open", headers=b.h)).json()["open"] == []
    assert (await send(client, b, a)).status_code == 404
    left = (await db.execute(select(BrowserSyncRecord.kind).where(BrowserSyncRecord.user_id == u.id))).scalars().all()
    assert left == ["shared"]


async def test_limits(client, db, monkeypatch):
    u = await make_user(db)
    a, b = await device(client, u, shares=True), await device(client, u, "Laptop")
    assert (await send(client, a, b, blob=blob(64 * 1024 + 30))).status_code == 200
    assert (await send(client, a, b, blob=blob(64 * 1024 + 65))).status_code == 422
    assert (await client.put(f"{API}/open", headers=a.h, json={"blob": blob(256 * 1024 + 65)})).status_code == 422
    assert (await client.put(f"{API}/shared/tabs", headers=a.h, json={"base": 0, "blob": blob(512 * 1024 + 65)})).status_code == 422
    monkeypatch.setattr(bs, "MAX_SENT_PENDING", 3)
    monkeypatch.setattr(bs, "SENT_AT_ONCE", 2)
    assert [(await send(client, a, b)).status_code for _ in range(3)] == [200, 200, 409]
    got = await look(client, b)
    assert len(got["sent"]) == 2 and got["more"] is True
    monkeypatch.setattr(bs, "MAX_SENT_PENDING", 100)
    monkeypatch.setattr(bs, "MAX_SENT_PERSON", 3)
    assert (await send(client, b, a)).status_code == 409


async def test_sweep_and_a_deleted_account(client, db):
    from app.passwords import service

    u = await make_user(db)
    a, b = await device(client, u), await device(client, u, "Laptop")
    await send(client, a, b)
    await client.put(f"{API}/open", headers=a.h, json={"blob": blob()})
    old = datetime.now(timezone.utc) - timedelta(days=31)
    await db.execute(update(BrowserSyncRecord).where(BrowserSyncRecord.user_id == u.id).values(created_at=old, updated_at=old))
    await db.commit()
    assert (await look(client, b))["sent"] == []
    out = await service.sweep(db)
    assert out["tabs_sent"] >= 1 and out["tabs_open"] >= 1

    await send(client, a, b)
    from sqlalchemy import text

    await db.execute(text("DELETE FROM users WHERE id = :id"), {"id": u.id})
    await db.commit()
    for model in (BrowserSyncState, BrowserSyncDevice, BrowserSyncRecord):
        assert await db.scalar(select(func.count()).select_from(model).where(model.user_id == u.id)) == 0


async def test_a_phone_is_told_from_whom_and_never_what(client, db, monkeypatch):
    from app.browser_sync import notify

    told = []

    async def deliver(_db, user_id, payload, only=None):
        told.append((user_id, payload, only))
        return 1

    monkeypatch.setattr(notify.dispatch, "deliver", deliver)
    # The app's own maker belongs to the running server; here it is this test's database.
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def maker():
        yield db

    monkeypatch.setattr(notify.dispatch, "_session_maker", maker)
    u = await make_user(db)
    a = await device(client, u, "Kitchen PC")
    p = await device(client, u, "Pixel", platform="android", kind="phone", install=INSTALL)
    rid = str(uuid.uuid4())
    assert (await send(client, a, p, id=rid)).status_code == 200
    for _ in range(50):
        if told:
            break
        await asyncio.sleep(0.05)
    [(uid, payload, only)] = told
    assert uid == u.id and payload.category == "sent_tab" and payload.urgency == "high"
    assert payload.title == "A tab from Kitchen PC" and payload.body == "Tap to open it."
    assert payload.extra == {"kind": "sent_tab", "id": rid}

    class Row:
        user_agent = None

    from app.notifications import devices

    row = Row()
    monkeypatch.setattr(devices, "native_install", lambda ua: ua)
    row.user_agent = INSTALL
    assert only(row)
    row.user_agent = "ffffffffffff"
    assert not only(row)
    # A computer hears of it over its own connection; no phone buzzes for that.
    b = await device(client, u, "Laptop")
    assert (await send(client, a, b)).status_code == 200
    await asyncio.sleep(0.1)
    assert len(told) == 1
    # Switched off, nothing goes out.
    r = await client.patch("/api/notifications/preferences", headers=bearer(u), json={"sent_tab": False})
    assert r.status_code == 200 and r.json()["sent_tab"] is False
    assert (await send(client, a, p)).status_code == 200
    await asyncio.sleep(0.2)
    assert len(told) == 1


async def test_a_locked_device_hears_of_tabs_and_of_nothing_else(client, db, fake_redis):  # noqa: F811
    from app.passwords import live

    u = await make_user(db)
    v = await setup_vault(client, u)
    a, b = await device(client, u), await device(client, u, "Laptop")
    rev = (await look(client, b))["rev"]
    ws = Socket()
    await ws.accepted()
    ws.send({"token": b.token, "tabs": True})
    assert await ws.recv_json() == {"t": "hello", "tabs": rev}
    await live.publish([u.id], {"t": "changed", "vault": v.vault_id, "revision": 9})
    r = await send(client, a, b)
    # The vault's news isn't for a socket without a session; the tab's is, as a number.
    assert await ws.recv_json() == {"t": "tabs", "rev": r.json()["rev"]}
    assert all(set(json.loads(d)) == {"t", "rev"} for _, d in fake_redis.published if json.loads(d).get("t") == "tabs")
    await ws.close()


@pytest.mark.parametrize("extra", [{}, {"tabs": True, "session": "pws_nope"}, {"tabs": "yes"}])
async def test_only_a_device_that_asks_for_tabs_gets_in_without_a_session(client, db, fake_redis, extra):  # noqa: F811
    d = await device(client, await make_user(db))
    ws = Socket()
    await ws.accepted()
    ws.send({"token": d.token, **extra})
    assert await ws.closed_with() == 4401
    await ws.close()


async def test_a_signed_in_page_cant_listen_without_a_session(client, db, fake_redis):  # noqa: F811
    u = await make_user(db)
    ws = Socket()
    await ws.accepted()
    ws.send({"token": bearer(u)["Authorization"].split(" ", 1)[1], "tabs": True})
    assert await ws.closed_with() == 4401
    await ws.close()
