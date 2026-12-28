"""Promptly Home: a home, its people, and the devices of the Home Assistant
it's connected to. They belong to that home alone: not to another home, and
not to this server's admin. (Connecting it, and what's said to it:
``test_home_connect.py``.)"""
from __future__ import annotations

import asyncio
import base64
import json
import uuid
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from tests.test_maps_timeline import _hdr, _other

LAMP = {"id": "light.lamp", "domain": "light", "name": "Lamp", "state": "off", "area": "lounge", "bri": 0}
TEMP = {"id": "sensor.temp", "domain": "sensor", "name": "Temperature", "state": "21.5", "unit": "°C", "cls": "temperature"}
TOKEN = "t" * 60


class FakeBox:
    """A home's connected Home Assistant, as the rest of Promptly hears it:
    a test says what it says and answers what it's asked."""

    def __init__(self, box_id: str, home_id: str) -> None:
        self.box_id, self.home_id = uuid.UUID(box_id), uuid.UUID(home_id)
        self.from_server: asyncio.Queue = asyncio.Queue()
        self.waiting: dict[int, asyncio.Future] = {}
        self.live = None

    async def ask(self, op: str, args: dict):
        rid = len(self.waiting) + 1
        self.waiting[rid] = asyncio.get_running_loop().create_future()
        await self.from_server.put({"t": "req", "id": rid, "op": op, "args": args})
        return await self.waiting[rid]

    async def dial(self) -> None:
        from app.home import relay

        self.live = await relay.join(self.box_id, self.home_id, self.ask)

    async def say(self, msg: dict) -> None:
        from app.home import relay

        if msg["t"] != "res":
            await relay.hear(self.live, msg)
        elif msg["ok"]:
            self.waiting[msg["id"]].set_result(msg.get("data"))
        else:
            self.waiting[msg["id"]].set_exception(RuntimeError(msg["error"]))

    async def hear(self, t: str) -> dict:
        while True:
            msg = await asyncio.wait_for(self.from_server.get(), timeout=5)
            if msg.get("t") == t:
                return msg

    async def hang_up(self) -> None:
        from app.home import relay

        if self.live is not None:
            await relay.leave(self.live)
            self.live = None


@pytest.fixture
async def client(db, monkeypatch):
    from app import rate_limit
    from app.home import connection, relay
    from app.main import app

    # Two of our own services that are really here, not twenty names that
    # take a resolver without internet seconds each.
    monkeypatch.setattr(connection, "INTERNAL_HOSTS", frozenset({"postgres", "redis"}))

    relay.reset()
    rate_limit._settings.RATE_LIMIT_ENABLED = False
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            yield c
    finally:
        rate_limit._settings.RATE_LIMIT_ENABLED = True
        relay.reset()


async def _turn_on(client, admin) -> None:
    r = await client.patch("/api/admin/home/settings", headers=_hdr(admin), json={"enabled": True})
    assert r.json()["enabled"] is True


async def _connect(client, who, home_id: str | None = None) -> tuple[dict, str]:
    """A home of ``who``'s with a Home Assistant connected: what it's called
    here, and the home's id. Nothing is really called."""
    from app.home import connection

    with patch.object(connection, "try_out", AsyncMock()), patch.object(connection, "start", lambda _box: None):
        body = {"address": "http://192.168.1.20:8123", "token": TOKEN, **({"home_id": home_id} if home_id else {})}
        r = await client.post("/api/home/connect", headers=_hdr(who), json=body)
    assert r.status_code == 200, r.text
    return {"box": {"id": r.json()["box_id"]}}, r.json()["home_id"]


async def _home_with(client, who, entities, areas=()) -> tuple[dict, str, FakeBox]:
    """…with these devices, as they are now."""
    prepared, home_id = await _connect(client, who)
    box = FakeBox(prepared["box"]["id"], home_id)
    await box.dial()
    await box.say({"t": "snapshot", "areas": list(areas), "entities": entities})
    return prepared, home_id, box


async def _wait(pred, seconds: float = 3.0) -> None:
    for _ in range(int(seconds / 0.02)):
        if pred():
            return
        await asyncio.sleep(0.02)
    raise AssertionError("timed out")


async def _answer(box, data=None, n=1):
    """Say yes to the next ``n`` things the server asks, and return them."""
    asked = []
    for _ in range(n):
        ask = await box.hear("req")
        asked.append(ask)
        await box.say({"t": "res", "id": ask["id"], "ok": True, "data": data})
    return asked


# ------------------------------------------------------------------ the switch


async def test_off_until_an_admin_turns_it_on(user, client):
    body = {"address": "http://192.168.1.20:8123", "token": TOKEN}
    assert (await client.get("/api/home/available", headers=_hdr(user))).json() == {"available": False}
    assert (await client.get("/api/home", headers=_hdr(user))).status_code == 404
    assert (await client.post("/api/home/connect", headers=_hdr(user), json=body)).status_code == 404
    await _turn_on(client, user)
    assert (await client.get("/api/home/available", headers=_hdr(user))).json() == {"available": True}
    # Nobody has a home until they connect one. (The admin may reach the server's own network.)
    assert (await client.get("/api/home", headers=_hdr(user))).json() == {"homes": [], "near": True}


async def test_only_an_admin_has_the_switch_and_it_is_all_they_have(user, client, db):
    sam = await _other(db)
    assert (await client.get("/api/admin/home/settings", headers=_hdr(sam))).status_code == 403
    assert (await client.patch("/api/admin/home/settings", headers=_hdr(sam), json={"enabled": True})).status_code == 403
    assert (await client.get("/api/admin/home/settings", headers=_hdr(user))).json() == {"enabled": False}
    from app.home.admin_router import router

    assert {r.path for r in router.routes} == {"/settings"}


# ------------------------------------------------------------------ devices


async def test_devices_reach_the_home_and_a_switch_reaches_it(user, client, db):
    from app.home import relay

    await _turn_on(client, user)
    sam = await _other(db)
    junk = {"id": "script.x", "domain": "script", "name": "nope", "state": "off"}
    prepared, home_id, box = await _home_with(client, sam, [LAMP, TEMP, junk, "rubbish"], [{"id": "lounge", "name": "Lounge"}])

    home = (await client.get("/api/home", headers=_hdr(sam))).json()["homes"][0]
    assert home["boxes"][0]["online"] is True and home["areas"] == [{"id": "lounge", "name": "Lounge"}]
    by_id = {e["id"]: e for e in home["entities"]}
    assert set(by_id) == {"light.lamp", "sensor.temp"}
    assert by_id["light.lamp"]["can_switch"] is True and by_id["sensor.temp"]["can_switch"] is False

    # Nothing changed: the poll says so in one number.
    rev = home["rev"]
    assert (await client.get(f"/api/home/{home_id}/state?after={rev}", headers=_hdr(sam))).json() == {"rev": rev, "changed": False}

    # Switch the lamp: it's asked, answers, then says the new state.
    async def box_side():
        ask = await box.hear("req")
        assert (ask["op"], ask["args"]["entity"], ask["args"]["action"]) == ("do", "light.lamp", "turn_on")
        await box.say({"t": "res", "id": ask["id"], "ok": True})
        await box.say({"t": "state", "e": {**LAMP, "state": "on", "bri": 80}})

    side = asyncio.create_task(box_side())
    body = {"box_id": prepared["box"]["id"], "entity_id": "light.lamp", "action": "turn_on"}
    assert (await client.post(f"/api/home/{home_id}/act", headers=_hdr(sam), json=body)).json() == {"ok": True}
    await side
    await _wait(lambda: relay.rev(uuid.UUID(home_id)) > rev)
    after = (await client.get(f"/api/home/{home_id}/state?after={rev}", headers=_hdr(sam))).json()
    assert after["changed"] is True
    assert {e["id"]: e["state"] for e in after["entities"]}["light.lamp"] == "on"

    # A sensor can't be switched, and nor can something that was never listed.
    for bad in ({**body, "entity_id": "sensor.temp"}, {**body, "action": "unlock"}):
        assert (await client.post(f"/api/home/{home_id}/act", headers=_hdr(sam), json=bad)).status_code == 400
    assert (await client.post(f"/api/home/{home_id}/act", headers=_hdr(sam), json={**body, "entity_id": "light.other"})).status_code == 409

    # It goes away: the home still sees its devices, marked offline.
    await box.hang_up()
    home = (await client.get("/api/home", headers=_hdr(sam))).json()["homes"][0]
    assert home["boxes"][0]["online"] is False
    assert {e["id"] for e in home["entities"]} == {"light.lamp", "sensor.temp"} and not any(e["online"] for e in home["entities"])
    assert (await client.post(f"/api/home/{home_id}/act", headers=_hdr(sam), json=body)).status_code == 409


async def test_one_that_says_no_is_an_error_not_a_hang(user, client):
    await _turn_on(client, user)
    prepared, home_id, box = await _home_with(client, user, [LAMP])

    async def box_side():
        ask = await box.hear("req")
        await box.say({"t": "res", "id": ask["id"], "ok": False, "error": "The lamp isn't answering."})

    side = asyncio.create_task(box_side())
    r = await client.post(f"/api/home/{home_id}/act", headers=_hdr(user), json={"box_id": prepared["box"]["id"], "entity_id": "light.lamp", "action": "toggle"})
    await side
    assert r.status_code == 502 and "isn't answering" in r.json()["detail"]
    await box.hang_up()


# ------------------------------------------------------------------ whose it is


async def test_another_home_and_the_admin_see_nothing(user, client, db):
    """``user`` is this server's admin; Ann has a home of her own."""
    await _turn_on(client, user)
    sam, ann = await _other(db), await _other(db)
    p1, h1, b1 = await _home_with(client, sam, [LAMP])
    _p2, h2 = await _connect(client, ann)
    bid = p1["box"]["id"]
    body = {"box_id": bid, "entity_id": "light.lamp", "action": "turn_on"}
    for outsider in (ann, user):
        homes = (await client.get("/api/home", headers=_hdr(outsider))).json()["homes"]
        assert all(h["id"] != h1 and not h["entities"] for h in homes)
        assert (await client.get(f"/api/home/{h1}/state", headers=_hdr(outsider))).status_code == 404
        for home in (h1, h2):  # not through her own home either
            assert (await client.post(f"/api/home/{home}/act", headers=_hdr(outsider), json=body)).status_code == 404
            base = f"/api/home/{home}/boxes/{bid}"
            for call in (
                client.get(f"{base}/connection", headers=_hdr(outsider)),
                client.put(f"{base}/connection", headers=_hdr(outsider), json={"address": "http://10.0.0.1", "token": TOKEN}),
                client.delete(base, headers=_hdr(outsider)),
                client.put(f"{base}/rooms/order", headers=_hdr(outsider), json={"order": ["a"]}),
                client.put(f"{base}/shows", headers=_hdr(outsider), json={"area": "", "what": "quiet", "value": []}),
                client.put(f"{base}/door", headers=_hdr(outsider), json={"entity_id": "light.lamp", "on": True}),
                client.post(f"{base}/rooms/lounge/lights", headers=_hdr(outsider), json={"on": True}),
            ):
                assert (await call).status_code == 404
    assert b1.from_server.empty()  # nothing was asked of it
    await b1.hang_up()


async def test_members_use_the_home_and_only_the_owner_runs_it(user, client, db):
    """Members use it and the owner runs it (co-owners: test_home_manage).
    There are no guests."""
    await _turn_on(client, user)
    sam, kim = await _other(db), await _other(db)
    prepared, home_id = await _connect(client, sam)
    assert (await client.post(f"/api/home/{home_id}/members", headers=_hdr(sam), json={"username": kim.username})).status_code == 200
    assert (await client.post(f"/api/home/{home_id}/members", headers=_hdr(sam), json={"username": "nobody-here"})).status_code == 404
    home = (await client.get("/api/home", headers=_hdr(kim))).json()["homes"][0]
    assert home["role"] == "member" and {m["role"] for m in home["members"]} == {"owner", "member"}
    assert (await client.patch(f"/api/home/{home_id}", headers=_hdr(kim), json={"name": "Mine now"})).status_code == 403
    assert (await client.post(f"/api/home/{home_id}/members", headers=_hdr(kim), json={"username": user.username})).status_code == 403
    assert (await client.delete(f"/api/home/{home_id}/boxes/{prepared['box']['id']}", headers=_hdr(kim))).status_code == 403
    assert (await client.patch(f"/api/home/{home_id}", headers=_hdr(sam), json={"name": "Sam and Kim's"})).status_code == 200
    # They can leave; the owner can't.
    assert (await client.delete(f"/api/home/{home_id}/members/{sam.id}", headers=_hdr(sam))).status_code == 409
    assert (await client.delete(f"/api/home/{home_id}/members/{kim.id}", headers=_hdr(kim))).status_code == 200
    assert (await client.get("/api/home", headers=_hdr(kim))).json()["homes"] == []
    assert (await client.get(f"/api/home/{home_id}/state", headers=_hdr(kim))).status_code == 404


def test_what_it_says_is_cut_to_what_we_know():
    from app.home import relay

    assert relay.clean_entity({"id": "light.x", "domain": "switch", "name": "x", "state": "on"}) is None  # domains disagree
    assert relay.clean_entity({"id": "lock.door", "domain": "lock", "name": "Door", "state": "locked", "extra": {"a": 1}}) == {
        "id": "lock.door", "domain": "lock", "name": "Door", "state": "locked",
    }
    long = relay.clean_entity({"id": "sensor.a", "domain": "sensor", "name": "n" * 500, "state": "s" * 500, "bri": 400})
    assert len(long["name"]) == 120 and len(long["state"]) == 64 and "bri" not in long
    assert "lock" not in relay.SWITCHABLE and "cover" not in relay.SWITCHABLE
    # Extras are cut to the ones we know.
    x = relay.clean_entity({"id": "light.a", "domain": "light", "name": "a", "state": "on", "x": {"k": 2700, "modes": ["color_temp", "xy"], "rgb": [255, 0, 0], "junk": "no", "title": 5}})["x"]
    assert x == {"k": 2700, "modes": ["color_temp", "xy"], "rgb": [255, 0, 0]}


async def test_one_that_just_connected_shows_what_it_last_had_until_it_speaks(user, client):
    """…and that can be looked at, not switched."""
    await _turn_on(client, user)
    prepared, home_id, box = await _home_with(client, user, [LAMP])
    await box.hang_up()
    await box.dial()
    home = (await client.get("/api/home", headers=_hdr(user))).json()["homes"][0]
    assert home["boxes"][0]["online"] is False
    assert [(e["id"], e["online"]) for e in home["entities"]] == [("light.lamp", False)]
    body = {"box_id": prepared["box"]["id"], "entity_id": "light.lamp", "action": "turn_on"}
    assert (await client.post(f"/api/home/{home_id}/act", headers=_hdr(user), json=body)).status_code == 409
    await box.say({"t": "snapshot", "areas": [], "entities": [LAMP]})
    home = (await client.get("/api/home", headers=_hdr(user))).json()["homes"][0]
    assert home["entities"][0]["online"] is True
    await box.hang_up()


# ------------------------------------------------------------------ more than on and off

DOOR = {"id": "lock.front", "domain": "lock", "name": "Front door", "state": "locked"}
GARAGE = {"id": "cover.garage", "domain": "cover", "name": "Garage", "state": "closed", "cls": "garage"}
BLIND = {"id": "cover.blind", "domain": "cover", "name": "Blind", "state": "open", "x": {"pos": 100}}
HEAT = {"id": "climate.hall", "domain": "climate", "name": "Hall", "state": "heat", "x": {"target": 20, "modes": ["off", "heat"], "min": 7, "max": 35}}
BULB = {"id": "light.bulb", "domain": "light", "name": "Bulb", "state": "on", "bri": 50, "x": {"modes": ["color_temp"], "kmin": 2000, "kmax": 6500}}


async def test_setting_a_value_is_checked_then_passed_to_the_box(user, client):
    await _turn_on(client, user)
    prepared, home_id, box = await _home_with(client, user, [BULB, HEAT, BLIND])
    url, base = f"/api/home/{home_id}/act", {"box_id": prepared["box"]["id"]}

    side = asyncio.create_task(_answer(box, n=3))
    for body in (
        {"entity_id": "light.bulb", "action": "set", "value": {"bri": 30, "k": 2700, "nonsense": 1}},
        {"entity_id": "climate.hall", "action": "temperature", "value": 21.5},
        {"entity_id": "cover.blind", "action": "position", "value": 40},
    ):
        assert (await client.post(url, headers=_hdr(user), json={**base, **body})).status_code == 200
    asked = [a["args"] for a in await side]
    assert asked == [
        {"entity": "light.bulb", "action": "set", "value": {"bri": 30, "k": 2700}},
        {"entity": "climate.hall", "action": "temperature", "value": 21.5},
        {"entity": "cover.blind", "action": "position", "value": 40},
    ]
    for bad in (
        {"entity_id": "light.bulb", "action": "set", "value": {"bri": 400}},
        {"entity_id": "climate.hall", "action": "mode", "value": "cool"},  # not one of its modes
        {"entity_id": "cover.blind", "action": "position", "value": 140},
        {"entity_id": "climate.hall", "action": "temperature", "value": 40},  # above what it can be set to
        {"entity_id": "light.bulb", "action": "unlock"},
    ):
        assert (await client.post(url, headers=_hdr(user), json={**base, **bad})).status_code == 400, bad
    await box.hang_up()


async def test_a_lock_and_a_garage_door_want_a_yes_first(user, client):
    await _turn_on(client, user)
    prepared, home_id, box = await _home_with(client, user, [DOOR, GARAGE, BLIND])
    home = (await client.get("/api/home", headers=_hdr(user))).json()["homes"][0]
    assert {e["id"]: e["careful"] for e in home["entities"]} == {"lock.front": True, "cover.garage": True, "cover.blind": False}
    url, base = f"/api/home/{home_id}/act", {"box_id": prepared["box"]["id"]}
    for body in ({"entity_id": "lock.front", "action": "unlock"}, {"entity_id": "cover.garage", "action": "open"}):
        assert (await client.post(url, headers=_hdr(user), json={**base, **body})).status_code == 428
    # Locking, closing, and an ordinary blind need no asking.
    side = asyncio.create_task(_answer(box, n=5))
    for body in (
        {"entity_id": "lock.front", "action": "lock"},
        {"entity_id": "cover.garage", "action": "close"},
        {"entity_id": "cover.blind", "action": "open"},
        {"entity_id": "lock.front", "action": "unlock", "confirm": True},
        {"entity_id": "cover.garage", "action": "open", "confirm": True},
    ):
        assert (await client.post(url, headers=_hdr(user), json={**base, **body})).status_code == 200, body
    assert [a["args"]["action"] for a in await side] == ["lock", "close", "open", "unlock", "open"]
    await box.hang_up()


# ------------------------------------------------------------------ rooms


async def test_the_rooms_order_is_ours_and_a_rooms_lights_go_together(user, client):
    await _turn_on(client, user)
    rooms = [{"id": "lounge", "name": "Lounge"}, {"id": "study", "name": "Study"}]
    lamps = [{**BULB, "id": "light.lamp", "area": "lounge"}, {**BULB, "id": "light.shelf", "area": "lounge"}, {**BULB, "id": "light.desk", "area": "study"}]
    prepared, home_id, box = await _home_with(client, user, lamps, rooms)
    base = f"/api/home/{home_id}/boxes/{prepared['box']['id']}"
    assert (await client.put(f"{base}/rooms/order", headers=_hdr(user), json={"order": ["study", "lounge"]})).status_code == 200
    assert box.from_server.empty()  # Home Assistant isn't told
    assert [a["id"] for a in (await client.get("/api/home", headers=_hdr(user))).json()["homes"][0]["areas"]] == ["study", "lounge"]
    side = asyncio.create_task(_answer(box, n=2))
    assert (await client.post(f"{base}/rooms/lounge/lights", headers=_hdr(user), json={"on": False})).status_code == 200
    assert (await client.post(f"{base}/rooms/lounge/lights", headers=_hdr(user), json={"bri": 40})).status_code == 200
    assert [(a["op"], a["args"]) for a in await side] == [
        ("room.lights", {"entities": ["light.lamp", "light.shelf"], "action": "turn_off"}),
        ("room.dim", {"entities": ["light.lamp", "light.shelf"], "bri": 40}),
    ]
    assert (await client.post(f"{base}/rooms/attic/lights", headers=_hdr(user), json={"on": True})).status_code == 404
    assert (await client.put(f"{base}/rooms/order", headers=_hdr(user), json={"order": ["../x"]})).status_code in (400, 422)
    assert box.from_server.empty()
    await box.hang_up()


def test_a_device_id_and_a_speaker_group_come_through_and_nothing_else_new():
    from app.home import relay

    got = relay.clean_entity({"id": "media_player.downstairs", "domain": "media_player", "name": "Downstairs", "state": "off", "dev": "abc123", "grp": True, "cls": "speaker", "members": ["x"]})
    assert got == {"id": "media_player.downstairs", "domain": "media_player", "name": "Downstairs", "state": "off", "dev": "abc123", "grp": True, "cls": "speaker"}
    assert "grp" not in relay.clean_entity({"id": "light.a", "domain": "light", "name": "A", "state": "on", "grp": "yes"})


# ------------------------------------------------------------------ every kind of device (Home phase 2, stage 1)

AC = {"id": "climate.ac", "domain": "climate", "name": "AC", "state": "off", "x": {"target": 23, "cur": 26, "min": 16, "max": 30, "step": 1, "modes": ["off", "auto", "cool", "heat"], "fans": ["low", "high", "auto"], "fan": "auto", "last": "cool", "can": ["temp", "fan", "off", "on"], "sys": "climate.ac"}}
ZONE = {"id": "climate.bed", "domain": "climate", "name": "Bedroom", "state": "fan_only", "x": {"target": 22, "modes": ["off", "fan_only"], "can": ["temp", "off", "on"], "sys": "climate.ac", "zone": True}}
WIIM = {"id": "media_player.kitchen", "domain": "media_player", "name": "Kitchen", "state": "playing", "cls": "speaker", "x": {"vol": 30, "muted": False, "title": "Song", "artist": "Band", "src": "Wi-Fi", "srcs": ["Wi-Fi", "Line In"], "members": ["media_player.kitchen"], "art": "abc123", "can": ["pause", "vol", "mute", "next", "src", "stop", "play", "group"]}}
WIIM2 = {"id": "media_player.lounge", "domain": "media_player", "name": "Lounge", "state": "idle", "cls": "speaker", "x": {"vol": 20, "can": ["pause", "vol", "play", "group"]}}
TV = {"id": "media_player.tv", "domain": "media_player", "name": "TV", "state": "off", "cls": "tv", "x": {"can": ["on", "off", "vol"]}}
ROBOT = {"id": "vacuum.robot", "domain": "vacuum", "name": "Robot", "state": "docked", "x": {"bat": 90, "can": ["start", "dock", "pause"]}}
MOVIE = {"id": "scene.movie", "domain": "scene", "name": "Movie night", "state": "2026-11-16T10:00:00+00:00", "x": {"opens": False}}
CEILING = {"id": "fan.ceiling", "domain": "fan", "name": "Ceiling fan", "state": "on", "x": {"pct": 50, "osc": False, "can": ["speed"]}}
MOWER = {"id": "lawn_mower.back", "domain": "lawn_mower", "name": "Mower", "state": "docked"}
ALARM = {"id": "alarm_control_panel.house", "domain": "alarm_control_panel", "name": "Alarm", "state": "disarmed"}


async def test_air_con_speakers_a_vacuum_and_a_scene_are_controlled_and_checked(user, client):
    await _turn_on(client, user)
    prepared, home_id, box = await _home_with(client, user, [AC, ZONE, WIIM, WIIM2, TV, ROBOT, MOVIE, CEILING, MOWER, ALARM])
    url, base = f"/api/home/{home_id}/act", {"box_id": prepared["box"]["id"]}
    good = [
        {"entity_id": "climate.ac", "action": "turn_on"},
        {"entity_id": "climate.ac", "action": "turn_off"},
        {"entity_id": "climate.ac", "action": "mode", "value": "cool"},
        {"entity_id": "climate.ac", "action": "fan", "value": "high"},
        {"entity_id": "climate.ac", "action": "temperature", "value": 24},
        {"entity_id": "climate.bed", "action": "turn_off"},
        {"entity_id": "media_player.kitchen", "action": "next"},
        {"entity_id": "media_player.kitchen", "action": "mute", "value": True},
        {"entity_id": "media_player.kitchen", "action": "source", "value": "Line In"},
        {"entity_id": "media_player.kitchen", "action": "join", "value": ["media_player.lounge"]},
        {"entity_id": "media_player.lounge", "action": "unjoin"},
        {"entity_id": "media_player.tv", "action": "turn_on"},
        {"entity_id": "vacuum.robot", "action": "start"},
        {"entity_id": "vacuum.robot", "action": "dock"},
        {"entity_id": "scene.movie", "action": "run"},
    ]
    side = asyncio.create_task(_answer(box, n=len(good)))
    for body in good:
        assert (await client.post(url, headers=_hdr(user), json={**base, **body})).status_code == 200, body
    asked = [a["args"] for a in await side]
    assert [(a["entity"], a["action"], a["value"]) for a in asked] == [(b["entity_id"], b["action"], b.get("value")) for b in good]
    for bad in (
        {"entity_id": "climate.ac", "action": "mode", "value": "dry"},  # not one of its modes
        {"entity_id": "climate.ac", "action": "fan", "value": "turbo"},  # not one of its fan speeds
        {"entity_id": "climate.ac", "action": "temperature", "value": 12},  # below what it can be set to
        {"entity_id": "climate.bed", "action": "fan", "value": "low"},  # a zone has no fan of its own
        {"entity_id": "media_player.kitchen", "action": "prev"},  # it didn't say it can
        {"entity_id": "media_player.kitchen", "action": "source", "value": "Bluetooth"},
        {"entity_id": "media_player.kitchen", "action": "mute", "value": "yes"},
        {"entity_id": "media_player.kitchen", "action": "turn_off"},  # a speaker with no power button
        {"entity_id": "media_player.kitchen", "action": "join", "value": ["media_player.tv"]},  # the TV can't be grouped
        {"entity_id": "media_player.kitchen", "action": "join", "value": ["media_player.kitchen"]},  # itself
        {"entity_id": "media_player.kitchen", "action": "join", "value": ["light.lamp"]},
        {"entity_id": "media_player.lounge", "action": "next"},
        {"entity_id": "media_player.tv", "action": "play"},
        {"entity_id": "vacuum.robot", "action": "locate"},
        {"entity_id": "vacuum.robot", "action": "turn_on"},
        {"entity_id": "fan.ceiling", "action": "oscillate", "value": True},  # this fan doesn't turn its head
        {"entity_id": "scene.movie", "action": "turn_off"},
        {"entity_id": "lawn_mower.back", "action": "start"},  # shown, with nothing to press yet
        {"entity_id": "alarm_control_panel.house", "action": "disarm"},
    ):
        assert (await client.post(url, headers=_hdr(user), json={**base, **bad})).status_code == 400, bad
    await box.hang_up()


async def test_a_kind_we_have_no_controls_for_is_still_shown_and_an_alarm_asks_first(user, client):
    await _turn_on(client, user)
    _prepared, _home_id, box = await _home_with(client, user, [MOWER, ALARM, ROBOT, MOVIE, AC, ZONE])
    got = {e["id"]: e for e in (await client.get("/api/home", headers=_hdr(user))).json()["homes"][0]["entities"]}
    assert got["lawn_mower.back"]["state"] == "docked" and got["lawn_mower.back"]["can_switch"] is False
    assert got["alarm_control_panel.house"]["careful"] is True and got["vacuum.robot"]["careful"] is False
    # A ducted system's zones say which unit they belong to.
    assert got["climate.bed"]["x"]["zone"] is True and got["climate.bed"]["x"]["sys"] == "climate.ac" and got["climate.ac"]["x"]["last"] == "cool"
    await box.hang_up()


def test_nothing_is_taken_that_is_a_kind_of_thing_with_a_made_up_name_or_oversized_extras():
    from app.home import relay

    assert relay.clean_entity({"id": "Bad Domain.x", "domain": "Bad Domain", "name": "x", "state": "on"}) is None
    assert relay.clean_entity({"id": "a" * 40 + ".x", "domain": "a" * 40, "name": "x", "state": "on"}) is None
    x = relay.clean_entity({"id": "media_player.a", "domain": "media_player", "name": "a", "state": "playing", "x": {
        "srcs": ["s" * 200] * 100, "members": ["media_player.b"] * 100, "can": ["play", True, {"no": 1}], "artist": "a" * 500, "art": "h" * 99, "zone": "yes", "junk": 1,
    }})["x"]
    assert len(x["srcs"]) == 40 and len(x["srcs"][0]) == 60 and len(x["members"]) == 32 and x["can"] == ["play"]
    assert len(x["artist"]) == 120 and len(x["art"]) == 16 and "zone" not in x and "junk" not in x
    assert relay.can_do({"domain": "media_player", "x": {}}, "next") is True  # one that doesn't say: taken at its word
    assert relay.can_do({"domain": "media_player", "x": {"can": []}}, "next") is False


async def test_someone_in_another_home_cannot_command_or_see_a_pictures_of_this_ones_devices(user, client, db):
    await _turn_on(client, user)
    prepared, home_id, box = await _home_with(client, user, [WIIM, AC])
    other = await _other(db)
    theirs_prepared, theirs = await _connect(client, other)
    mine_box, their_box = prepared["box"]["id"], theirs_prepared["box"]["id"]
    for home, box_id in ((home_id, mine_box), (theirs, mine_box)):
        r = await client.post(f"/api/home/{home}/act", headers=_hdr(other), json={"box_id": box_id, "entity_id": "climate.ac", "action": "turn_on"})
        assert r.status_code == 404, (home, box_id)
        assert (await client.get(f"/api/home/{home}/boxes/{box_id}/art/media_player.kitchen", headers=_hdr(other))).status_code == 404
    # Their own, asked for this home's speaker: nothing there.
    assert (await client.get(f"/api/home/{theirs}/boxes/{their_box}/art/media_player.kitchen", headers=_hdr(other))).status_code == 404
    await box.hang_up()


async def test_the_picture_of_what_is_playing_comes_through_only_as_a_small_image(user, client):
    await _turn_on(client, user)
    prepared, home_id, box = await _home_with(client, user, [WIIM, WIIM2])
    url = f"/api/home/{home_id}/boxes/{prepared['box']['id']}/art"
    png = base64.b64encode(b"\x89PNG fake").decode()
    side = asyncio.create_task(_answer(box, {"type": "image/png", "b64": png}))
    r = await client.get(f"{url}/media_player.kitchen", headers=_hdr(user))
    assert r.status_code == 200 and r.headers["content-type"] == "image/png" and r.headers["x-content-type-options"] == "nosniff" and r.content == b"\x89PNG fake"
    assert [(a["op"], a["args"]) for a in await side] == [("art", {"entity": "media_player.kitchen"})]
    # Nothing playing a picture: not asked for at all. A page as "a picture", or a huge one: refused.
    assert (await client.get(f"{url}/media_player.lounge", headers=_hdr(user))).status_code == 404
    assert (await client.get(f"{url}/light.lamp", headers=_hdr(user))).status_code == 404
    for data in ({"type": "text/html", "b64": png}, {"type": "image/svg+xml", "b64": png}, {"type": "image/png", "b64": base64.b64encode(b"x" * (300 * 1024 + 1)).decode()}, {"type": "image/png", "b64": "not base64!"}):
        side = asyncio.create_task(_answer(box, data))
        assert (await client.get(f"{url}/media_player.kitchen", headers=_hdr(user))).status_code == 404, data["type"]
        await side
    await box.hang_up()
