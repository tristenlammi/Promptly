"""Promptly Home: who looks after a home, and what happens when its owner goes.

Members use a home; its owner and the co-owners the owner picked look after
it; choosing co-owners, passing the home on and deleting it are the owner's
alone. A home is never left without an owner."""
from __future__ import annotations

import asyncio
import uuid
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy import select

from tests.test_home import LAMP, TOKEN, FakeBox, _connect, _home_with, _turn_on, client  # noqa: F401
from tests.test_maps_timeline import _hdr, _other

LOUNGE = {"id": "lounge", "name": "Lounge"}
_BOXES: list["Box"] = []


@pytest.fixture(autouse=True)
async def _boxes_stop_answering():
    """What answers for one ends with its test, stopped or not."""
    yield
    loop = asyncio.get_running_loop()
    mine = [box._run for box in _BOXES if box._run.get_loop() is loop]
    _BOXES.clear()
    for task in mine:
        task.cancel()
    await asyncio.gather(*mine, return_exceptions=True)


class Box:
    """A connected Home Assistant that says yes to everything it's asked."""

    def __init__(self, fake: FakeBox) -> None:
        self.fake = fake
        self.asked: list[str] = []
        self._run = asyncio.create_task(self._answer())
        _BOXES.append(self)

    async def _answer(self) -> None:
        while True:
            msg = await self.fake.hear("req")
            self.asked.append(msg["op"])
            await self.fake.say({"t": "res", "id": msg["id"], "ok": True, "data": [] if msg["op"].startswith("music.") else None})

    async def stop(self) -> None:
        self._run.cancel()
        await self.fake.hang_up()


async def _home(client, owner):
    """A home ``owner`` owns, connected, with a lamp in its lounge."""
    prepared, home_id, fake = await _home_with(client, owner, [LAMP], [LOUNGE])
    return prepared, home_id, Box(fake)


async def _add(client, owner, home_id, who, role="member") -> None:
    assert (await client.post(f"/api/home/{home_id}/members", headers=_hdr(owner), json={"username": who.username})).status_code == 200
    if role != "member":
        assert (await client.patch(f"/api/home/{home_id}/members/{who.id}", headers=_hdr(owner), json={"role": role})).status_code == 200


async def _role(db, home_id: str, user_id) -> str | None:
    from app.home.models import HomeMember

    return (
        await db.execute(select(HomeMember.role).where(HomeMember.home_id == uuid.UUID(home_id), HomeMember.user_id == user_id))
    ).scalar_one_or_none()


# ------------------------------------------------------------------ who may do what

# (method, path, body). {h} the home, {b} its Home Assistant, {m} a member's id.
USING = [
    ("GET", "/api/home/{h}/state", None),
    ("POST", "/api/home/{h}/act", {"box_id": "{b}", "entity_id": "light.lamp", "action": "turn_on"}),
    ("POST", "/api/home/{h}/boxes/{b}/rooms/lounge/lights", {"on": True}),
    ("POST", "/api/home/{h}/lights/off", None),
]
SETTING_UP = [
    ("PATCH", "/api/home/{h}", {"name": "Ours"}),
    ("POST", "/api/home/{h}/members", {"username": "{extra}"}),
    ("GET", "/api/home/{h}/boxes/{b}/connection", None),
    ("PUT", "/api/home/{h}/boxes/{b}/connection", {"address": "http://192.168.1.21:8123", "token": TOKEN}),
    ("PUT", "/api/home/{h}/boxes/{b}/rooms/order", {"order": ["lounge"]}),
    ("PUT", "/api/home/{h}/boxes/{b}/shows", {"area": "lounge", "what": "temp", "value": ""}),
]
OWNERS_ALONE = [
    ("PATCH", "/api/home/{h}/members/{m}", {"role": "member"}),
    ("PUT", "/api/home/{h}/owner", {"user_id": "{nobody}"}),
]
# Last, because they take things away: the connection, then the home.
TAKING_AWAY = [("DELETE", "/api/home/{h}/boxes/{b}", None)]
DELETING = ("DELETE", "/api/home/{h}", None)


def _fill(value, words):
    if isinstance(value, str):
        for k, v in words.items():
            value = value.replace("{" + k + "}", v)
        return value
    if isinstance(value, dict):
        return {k: _fill(v, words) for k, v in value.items()}
    return value


async def _call(client, who, case, words) -> int:
    method, path, body = case
    r = await client.request(method, _fill(path, words), headers=_hdr(who), json=_fill(body, words) if body is not None else None)
    return r.status_code


def test_every_home_endpoint_is_in_the_table():
    """A new endpoint has to be put in one of the lists above, so someone
    decides who may call it."""
    from app.home.router import router

    listed = {(m, p.replace("{h}", "{home_id}").replace("{b}", "{box_id}")) for m, p, _ in USING + SETTING_UP + OWNERS_ALONE + TAKING_AWAY + [DELETING]}
    shape = {
        "/api/home/{home_id}/boxes/{box_id}/rooms/lounge/lights": "/api/home/{home_id}/boxes/{box_id}/rooms/{area_id}/lights",
        "/api/home/{home_id}/members/{m}": "/api/home/{home_id}/members/{user_id}",
    }
    listed = {(m, shape.get(p, p)) for m, p in listed}
    # Covered by their own tests: leaving / removing someone, a picture, the list of homes.
    listed |= {
        ("DELETE", "/api/home/{home_id}/members/{user_id}"),
        ("POST", "/api/home/{home_id}/undo"),  # test_home_pin.py: only for who it was given to
        ("GET", "/api/home/{home_id}/boxes/{box_id}/art/{entity_id}"),
        ("GET", "/api/home/{home_id}/boxes/{box_id}/history/{entity_id}"),  # test_home_history.py
        ("POST", "/api/home/connect"),  # test_home_connect.py
        ("PUT", "/api/home/{home_id}/boxes/{box_id}/door"),  # test_home_door.py
        ("GET", "/api/home"),
        ("GET", "/api/home/available"),
    }
    real = {(m, "/api/home" + r.path) for r in router.routes if hasattr(r, "methods") for m in r.methods if m != "HEAD"}
    assert real - listed == set(), f"not in the permission table: {sorted(real - listed)}"
    assert listed - real == set(), f"in the table but gone: {sorted(listed - real)}"


async def test_members_use_a_home_and_owners_and_co_owners_look_after_it(user, client, db, monkeypatch):
    """owner / co-owner / member / someone outside / an admin outside, for
    every Home endpoint. ``user`` is this server's admin, and in no home."""
    await _turn_on(client, user)
    sam, cora, mel, out, extra, pip = [await _other(db) for _ in range(6)]
    prepared, home_id, box = await _home(client, sam)
    await _add(client, sam, home_id, cora, "coowner")
    await _add(client, sam, home_id, mel)
    await _add(client, sam, home_id, pip)
    words = {"h": home_id, "b": prepared["box"]["id"], "m": str(pip.id), "extra": extra.username, "nobody": str(uuid.uuid4())}

    async def all_of(cases, who) -> set[int]:
        return {await _call(client, who, c, words) for c in cases}

    from app.home import connection

    monkeypatch.setattr(connection, "try_out", AsyncMock())
    monkeypatch.setattr(connection, "start", lambda _box: None)
    # Nobody outside the home learns it exists, an admin included.
    for stranger in (out, user):
        assert await all_of(USING + SETTING_UP + OWNERS_ALONE + TAKING_AWAY + [DELETING], stranger) == {404}
    assert (await client.get("/api/home", headers=_hdr(user))).json()["homes"] == []
    # A member uses it and sets nothing up.
    assert await all_of(USING, mel) == {200}
    assert await all_of(SETTING_UP + OWNERS_ALONE + TAKING_AWAY + [DELETING], mel) == {403}
    # A co-owner sets it up, and can't choose co-owners, pass it on or delete it.
    assert await all_of(USING + SETTING_UP, cora) == {200}
    assert await all_of(OWNERS_ALONE + [DELETING], cora) == {403}
    # The owner: everything. (Passing it to someone who isn't in it is a 404.)
    assert await all_of(USING + SETTING_UP, sam) == {200}
    assert await _call(client, sam, OWNERS_ALONE[0], words) == 200
    assert await _call(client, sam, OWNERS_ALONE[1], words) == 404
    homes = {who: (await client.get("/api/home", headers=_hdr(who))).json()["homes"][0] for who in (sam, cora, mel)}
    assert [homes[w]["role"] for w in (sam, cora, mel)] == ["owner", "coowner", "member"]
    assert [homes[w]["can_manage"] for w in (sam, cora, mel)] == [True, True, False]
    # A co-owner can disconnect it, like the owner; then the owner deletes the home.
    assert await _call(client, cora, TAKING_AWAY[0], words) == 200
    assert await _call(client, sam, DELETING, words) == 200
    assert (await client.get("/api/home", headers=_hdr(cora))).json()["homes"] == []
    await box.stop()


async def test_a_co_owner_cannot_take_the_home_or_remove_those_who_run_it(user, client, db):
    await _turn_on(client, user)
    sam, cora, cole, mel = [await _other(db) for _ in range(4)]
    prepared, home_id, box = await _home(client, sam)
    await _add(client, sam, home_id, cora, "coowner")
    await _add(client, sam, home_id, cole, "coowner")
    await _add(client, sam, home_id, mel)
    h = f"/api/home/{home_id}"
    # Not the owner, not another co-owner, and not themselves into the owner's seat.
    assert (await client.delete(f"{h}/members/{sam.id}", headers=_hdr(cora))).status_code == 403
    assert (await client.delete(f"{h}/members/{cole.id}", headers=_hdr(cora))).status_code == 403
    assert (await client.patch(f"{h}/members/{mel.id}", headers=_hdr(cora), json={"role": "coowner"})).status_code == 403
    assert (await client.patch(f"{h}/members/{cole.id}", headers=_hdr(cora), json={"role": "member"})).status_code == 403
    assert (await client.put(f"{h}/owner", headers=_hdr(cora), json={"user_id": str(cora.id)})).status_code == 403
    assert (await client.patch(f"{h}/members/{cora.id}", headers=_hdr(cora), json={"role": "owner"})).status_code == 422
    # They can take a member out, and a member can't take anyone out.
    assert (await client.delete(f"{h}/members/{cora.id}", headers=_hdr(mel))).status_code == 403
    assert (await client.delete(f"{h}/members/{mel.id}", headers=_hdr(cora))).status_code == 200
    # The owner's own role is never set this way; a co-owner can step down by leaving.
    assert (await client.patch(f"{h}/members/{sam.id}", headers=_hdr(sam), json={"role": "member"})).status_code == 409
    assert (await client.patch(f"{h}/members/{cole.id}", headers=_hdr(sam), json={"role": "member"})).status_code == 200
    assert (await client.delete(f"{h}/members/{cora.id}", headers=_hdr(cora))).status_code == 200
    assert await _role(db, home_id, sam.id) == "owner" and await _role(db, home_id, cole.id) == "member"
    await box.stop()


# ------------------------------------------------------------------ the owner going


async def test_the_owner_passes_the_home_on_and_stays_or_leaves(user, client, db):
    from app.home.models import Home

    await _turn_on(client, user)
    sam, cora, mel = [await _other(db) for _ in range(3)]
    prepared, home_id, box = await _home(client, sam)
    await _add(client, sam, home_id, cora, "coowner")
    await _add(client, sam, home_id, mel)
    h = f"/api/home/{home_id}"
    # The owner can't just leave: there'd be nobody.
    r = await client.delete(f"{h}/members/{sam.id}", headers=_hdr(sam))
    assert r.status_code == 409 and "Pass the home" in r.json()["detail"]
    # Passed on, staying: the old owner is a co-owner now.
    assert (await client.put(f"{h}/owner", headers=_hdr(sam), json={"user_id": str(mel.id)})).status_code == 200
    assert [await _role(db, home_id, u.id) for u in (sam, cora, mel)] == ["coowner", "coowner", "owner"]
    assert (await db.execute(select(Home.owner_id).where(Home.id == uuid.UUID(home_id)))).scalar_one() == mel.id
    assert (await client.put(f"{h}/owner", headers=_hdr(sam), json={"user_id": str(sam.id)})).status_code == 403
    # Passed on and leaving in one go. Its devices are as they were.
    assert (await client.put(f"{h}/owner", headers=_hdr(mel), json={"user_id": str(cora.id), "leave": True})).status_code == 200
    assert [await _role(db, home_id, u.id) for u in (sam, cora, mel)] == ["coowner", "owner", None]
    assert (await client.get("/api/home", headers=_hdr(mel))).json()["homes"] == []
    assert {e["id"] for e in (await client.get("/api/home", headers=_hdr(cora))).json()["homes"][0]["entities"]} == {"light.lamp"}
    await box.stop()


async def test_deleting_a_home_forgets_its_connection_and_tells_it_nothing(user, client, db):
    from app.home import connection
    from app.home.models import HomeBox

    await _turn_on(client, user)
    sam, mel = await _other(db), await _other(db)
    prepared, home_id, box = await _home(client, sam)
    await _add(client, sam, home_id, mel)
    stopped = []
    with patch.object(connection, "stop", AsyncMock(side_effect=stopped.append)):
        r = await client.delete(f"/api/home/{home_id}", headers=_hdr(sam))
    assert r.status_code == 200 and r.json() == {"ok": True}
    assert stopped == [uuid.UUID(prepared["box"]["id"])] and box.asked == []
    assert (await db.execute(select(HomeBox.id))).all() == []
    for who in (sam, mel):
        assert (await client.get("/api/home", headers=_hdr(who))).json()["homes"] == []
        assert (await client.get(f"/api/home/{home_id}/state", headers=_hdr(who))).status_code == 404
    await box.stop()


# ------------------------------------------------------------------ an account going


async def _delete_account(client, admin, who) -> int:
    r = await client.request("DELETE", f"/api/admin/users/{who.id}", headers=_hdr(admin), json={"confirm_username": who.username})
    return r.status_code


async def test_a_deleted_owners_home_goes_to_a_co_owner_first(user, client, db):
    from app.home.models import Home

    await _turn_on(client, user)
    sam, mel, cora = [await _other(db) for _ in range(3)]
    prepared, home_id, box = await _home(client, sam)
    await _add(client, sam, home_id, mel)  # here longer than the co-owner
    await _add(client, sam, home_id, cora, "coowner")
    # The admin is told how many, and nothing about the home.
    preview = (await client.get(f"/api/admin/users/{sam.id}/deletion-preview", headers=_hdr(user))).json()
    assert preview["homes_passed"] == 1 and preview["homes_wiped"] == 0
    assert "home" not in str({k: v for k, v in preview.items() if not k.startswith("homes_")}).lower()
    assert await _delete_account(client, user, sam) == 204
    assert [await _role(db, home_id, u.id) for u in (cora, mel)] == ["owner", "member"]
    assert (await db.execute(select(Home.owner_id).where(Home.id == uuid.UUID(home_id)))).scalar_one() == cora.id
    # The home carries on as it was.
    home = (await client.get("/api/home", headers=_hdr(mel))).json()["homes"][0]
    assert {e["id"] for e in home["entities"]} == {"light.lamp"}
    await box.stop()


async def test_with_no_co_owner_it_goes_to_whoever_has_been_there_longest(user, client, db):
    await _turn_on(client, user)
    sam, first, second = [await _other(db) for _ in range(3)]
    prepared, home_id, box = await _home(client, sam)
    await _add(client, sam, home_id, first)
    await asyncio.sleep(0.01)
    await _add(client, sam, home_id, second)
    assert await _delete_account(client, user, sam) == 204
    assert [await _role(db, home_id, u.id) for u in (first, second)] == ["owner", "member"]
    await box.stop()


async def test_a_deleted_owners_home_with_nobody_else_in_it_is_deleted(user, client, db):
    from app.auth.events import AuthEvent
    from app.home.models import Home

    await _turn_on(client, user)
    sam = await _other(db)
    prepared, home_id, box = await _home(client, sam)
    preview = (await client.get(f"/api/admin/users/{sam.id}/deletion-preview", headers=_hdr(user))).json()
    assert preview["homes_passed"] == 0 and preview["homes_wiped"] == 1
    assert await _delete_account(client, user, sam) == 204
    assert (await db.execute(select(Home.id).where(Home.id == uuid.UUID(home_id)))).first() is None
    from app.home.models import HomeBox

    assert (await db.execute(select(HomeBox.id))).all() == []
    line = (await db.execute(select(AuthEvent.detail).where(AuthEvent.event_type == "user_deleted"))).scalar_one()
    assert "homes_passed=0; homes_wiped=1" in line
    await box.stop()


async def test_someone_who_only_lives_in_a_home_just_leaves_it(user, client, db):
    await _turn_on(client, user)
    sam, mel = await _other(db), await _other(db)
    prepared, home_id, box = await _home(client, sam)
    await _add(client, sam, home_id, mel, "coowner")
    assert await _delete_account(client, user, mel) == 204
    home = (await client.get("/api/home", headers=_hdr(sam))).json()["homes"][0]
    assert [m["role"] for m in home["members"]] == ["owner"]
    await box.stop()


@pytest.mark.parametrize("stay", [True, False])
async def test_a_home_always_has_exactly_one_owner(user, client, db, stay):
    from app.home.models import Home, HomeMember

    await _turn_on(client, user)
    sam, mel = await _other(db), await _other(db)
    prepared, home_id, box = await _home(client, sam)
    await _add(client, sam, home_id, mel)
    assert (await client.put(f"/api/home/{home_id}/owner", headers=_hdr(sam), json={"user_id": str(mel.id), "leave": not stay})).status_code == 200
    owners = (await db.execute(select(HomeMember.user_id).where(HomeMember.home_id == uuid.UUID(home_id), HomeMember.role == "owner"))).scalars().all()
    assert owners == [mel.id] == [(await db.execute(select(Home.owner_id).where(Home.id == uuid.UUID(home_id)))).scalar_one()]
    await box.stop()
