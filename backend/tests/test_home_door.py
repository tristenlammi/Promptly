""""This is a door": a garage door or gate wired as a plain switch (or a
cover that doesn't say what it is) becomes an entrance everywhere the moment
somebody says so, and stops being one only with the home's PIN."""
from __future__ import annotations

import pytest

from tests.test_home import client  # noqa: F401
from tests.test_home_assistant import AREAS, LAMP, LOCK, _ctx, _home, _quiet
from tests.test_home_manage import _add
from tests.test_home_pin import PIN, _act, _said_yes, _set, _turn
from tests.test_maps_timeline import _hdr, _other

GATE = {"id": "switch.gate", "domain": "switch", "name": "Gate", "state": "off", "area": "lounge", "by": "e-shelly"}
SHUTTER = {"id": "cover.side", "domain": "cover", "name": "Side door", "state": "closed", "area": "lounge", "x": {"can": ["open", "close"]}}
EVENING = {"id": "scene.evening", "domain": "scene", "name": "Evening", "state": "x", "x": {"opens": False, "sets": ["light.lamp", "switch.gate"]}}
BRANDS = {"id": "scene.brands", "domain": "scene", "name": "Shelly scene", "state": "x", "by": "e-shelly", "x": {"opens": False}}
BOTH = {"id": "switch.both", "domain": "switch", "name": "Both", "state": "off", "x": {"sets": ["switch.gate", "switch.other"]}}
HOUSE = [LAMP, LOCK, GATE, SHUTTER, EVENING, BRANDS, BOTH]


async def _mark(client, who, home_id, prepared, entity, on=True, **more):  # noqa: F811
    return await client.put(f"/api/home/{home_id}/boxes/{prepared['box']['id']}/door", headers=_hdr(who), json={"entity_id": entity, "on": on, **more})


async def _seen(client, who):  # noqa: F811
    return {e["id"]: e for e in (await client.get("/api/home", headers=_hdr(who))).json()["homes"][0]["entities"]}


async def test_who_may_say_it_and_of_what(user, client, db):  # noqa: F811
    await _turn(client, user)
    sam, mel = await _other(db), await _other(db)
    prepared, home_id, box = await _home(client, sam, HOUSE)
    await _add(client, sam, home_id, mel)
    assert (await _mark(client, mel, home_id, prepared, "switch.gate")).status_code == 403
    assert (await _mark(client, user, home_id, prepared, "switch.gate")).status_code == 404
    assert (await _mark(client, sam, home_id, prepared, "light.lamp")).status_code == 400
    assert (await _mark(client, sam, home_id, prepared, "lock.front")).status_code == 400  # it's one already
    assert (await _mark(client, sam, home_id, prepared, "switch.nothing")).status_code == 404
    by = await _seen(client, sam)
    assert {i for i, e in by.items() if e["markable"]} >= {"switch.gate", "cover.side", "switch.both"} and not by["light.lamp"]["markable"]
    assert by["switch.gate"]["can_switch"] is True and by["switch.gate"]["careful"] is False
    await box.hang_up()


async def test_once_said_it_is_an_entrance_everywhere(user, client, db):  # noqa: F811
    from app.chat.tools.base import ToolError
    from app.chat.tools.home import HomeControlTool
    from app.home import assistant

    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, HOUSE)
    # Before: a switch like any other, and a scene like any other.
    r, asked = await _said_yes(box, _act(client, user, home_id, prepared, "switch.gate", "turn_on"))
    assert r.status_code == 200 and asked[0]["action"] == "turn_on"
    assert (await _mark(client, user, home_id, prepared, "switch.gate")).status_code == 200
    assert _quiet(box)  # Home Assistant isn't told

    by = await _seen(client, user)
    gate = by["switch.gate"]
    assert gate["door"] is True and gate["careful"] is True and gate["can_switch"] is False
    # What it's part of: a group, a scene that sets it, and its brand's scenes, which don't say.
    assert by["switch.both"]["careful"] and by["scene.evening"]["careful"] and by["scene.evening"]["doors"] == ["switch.gate"] and by["scene.brands"]["careful"]
    assert not by["light.lamp"]["careful"]
    # On and off can both open it (it may be a button), so both ask; and with a PIN, for that.
    for action in ("turn_on", "turn_off", "toggle"):
        assert (await _act(client, user, home_id, prepared, "switch.gate", action)).status_code == 428
    assert (await _act(client, user, home_id, prepared, "scene.evening", "run")).status_code == 428
    r, _ = await _said_yes(box, _act(client, user, home_id, prepared, "switch.gate", "turn_off", confirm=True))
    assert r.status_code == 200 and not r.json().get("undo")  # and nothing offers to undo it
    await _set(client, user, home_id)
    assert (await _act(client, user, home_id, prepared, "switch.gate", "turn_on", confirm=True)).status_code == 428
    r, _ = await _said_yes(box, _act(client, user, home_id, prepared, "switch.gate", "turn_on", confirm=True, pin=PIN))
    assert r.status_code == 200
    # Not the assistant, by any way of asking.
    for args in ({"target": "gate", "action": "on"}, {"target": "gate", "action": "off"}, {"target": "Evening", "action": "on"}, {"target": "Both", "action": "on"}):
        with pytest.raises(ToolError):
            await HomeControlTool().run(_ctx(db, user), args)
    for words in ("turn on the gate", "turn off the gate", "evening", "turn on evening", "turn off everything in the lounge"):
        ran = await assistant.quick_command(user.id, words)
        assert ran is None or ran[0] is False, words
    assert _quiet(box)
    # A lamp in the same room, and the room's lights, are as they were.
    r, asked = await _said_yes(box, client.post(f"/api/home/{home_id}/boxes/{prepared['box']['id']}/rooms/lounge/lights", headers=_hdr(user), json={"on": True}))
    assert r.status_code == 200 and asked == [{"entities": ["light.lamp"], "action": "turn_on"}]
    await box.hang_up()


async def test_it_stays_said_and_taking_it_back_takes_the_pin(user, client, db):  # noqa: F811
    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, HOUSE)
    assert (await _mark(client, user, home_id, prepared, "cover.side")).status_code == 200
    # Said again by Home Assistant, and after a restart: still a door.
    await box.say({"t": "state", "e": {**SHUTTER, "state": "open"}})
    assert (await _seen(client, user))["cover.side"]["door"] is True
    await box.hang_up()
    assert (await _seen(client, user))["cover.side"]["careful"] is True
    await box.dial()
    await box.say({"t": "snapshot", "areas": AREAS, "entities": HOUSE})
    assert (await _seen(client, user))["cover.side"]["careful"] is True
    # Closing one isn't asked about; opening is.
    assert (await _act(client, user, home_id, prepared, "cover.side", "open")).status_code == 428
    r, _ = await _said_yes(box, _act(client, user, home_id, prepared, "cover.side", "close"))
    assert r.status_code == 200

    await _set(client, user, home_id)
    assert (await _mark(client, user, home_id, prepared, "cover.side", on=False)).status_code == 428
    assert (await _mark(client, user, home_id, prepared, "cover.side", on=False, pin="0000")).status_code == 403
    assert (await _seen(client, user))["cover.side"]["door"] is True
    assert (await _mark(client, user, home_id, prepared, "cover.side", on=False, pin=PIN)).status_code == 200
    assert (await _seen(client, user))["cover.side"]["careful"] is False
    await box.hang_up()
