"""An automation that unlocks or opens something is never started by voice,
or from a chat, until somebody switches exactly that on: apart from saving
it, with a yes and the PIN again. It's off again whenever anything about
what was agreed to changes."""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from tests.test_home import client  # noqa: F401
from tests.test_home_assistant import ALL, _ctx, _home, _quiet
from tests.test_home_auto import _asked, _chain, _light, _make, _node, _save, _settled
from tests.test_home_manage import _add
from tests.test_home_pin import PIN, _said_yes, _set, _turn
from tests.test_maps_timeline import _hdr, _other

SAID = "Hey Promptly, let me in please"


async def _let_me_in(client, who, entities=ALL):  # noqa: F811
    """A home with a PIN and an automation that unlocks the front door."""
    prepared, home_id, box = await _home(client, who, entities)
    await _set(client, who, home_id)
    made = await _make(client, who, home_id, "Let me in")
    graph = _chain(_asked(), _node("a", "home.device", box=prepared["box"]["id"], entity="lock.front", action="unlock", name="Front door"))
    assert (await _save(client, who, home_id, made["id"], graph=graph, phrases=["let me in"], pin=PIN)).status_code == 200
    return prepared, home_id, box, made["id"], graph


async def _voice(client, who, home_id, auto_id, **body):  # noqa: F811
    return await client.put(f"/api/home/{home_id}/automations/{auto_id}/voice", headers=_hdr(who), json=body)


async def _kept(db, auto_id):
    from app.tasks.models import Task

    return (await db.execute(select(Task.home_voice).where(Task.id == uuid.UUID(auto_id)))).scalar_one()


async def _refused(db, who, box) -> None:
    """Both ways in: its phrase, and the assistant with its exact name."""
    from app.chat.tools.base import ToolError
    from app.chat.tools.home import HomeAutomationTool
    from app.home import automations

    ok, words = await automations.said(who.id, SAID)
    assert ok is False and "can't be started by voice" in words and "Home page" in words
    for name in ("Let me in", "let me in"):
        with pytest.raises(ToolError, match="can't be started by voice"):
            await HomeAutomationTool().run(_ctx(db, who), {"name": name})
    await db.commit()
    assert _quiet(box)


async def test_a_phrase_never_opens_a_door_until_that_is_switched_on_by_itself(user, client, db):  # noqa: F811
    from app.chat.tools.base import ToolError
    from app.chat.tools.home import HomeAutomationTool
    from app.home import automations

    await _turn(client, user)
    sam, mel = await _other(db), await _other(db)
    _p, home_id, box, auto_id, _g = await _let_me_in(client, sam)
    await _add(client, sam, home_id, mel)
    shown = (await client.get(f"/api/home/{home_id}/automations/{auto_id}", headers=_hdr(sam))).json()
    assert shown["opens"] is True and shown["voice"] is False
    await _refused(db, sam, box)
    await _refused(db, mel, box)

    # Its own yes and its own PIN, and only from somebody who may change it.
    assert (await _voice(client, mel, home_id, auto_id, on=True, confirm=True, pin=PIN)).status_code == 403
    assert (await _voice(client, user, home_id, auto_id, on=True, confirm=True, pin=PIN)).status_code == 404
    assert (await _voice(client, sam, home_id, auto_id, on=True, pin=PIN)).status_code == 428
    assert (await _voice(client, sam, home_id, auto_id, on=True, confirm=True)).status_code == 428
    assert (await _voice(client, sam, home_id, auto_id, on=True, confirm=True, pin="0000")).status_code == 403
    # A save can't bring it along.
    assert (await _save(client, sam, home_id, auto_id, enabled=True, voice=True, home_voice=["x"], pin=PIN)).status_code in (200, 422)
    assert await _kept(db, auto_id) is None
    await _refused(db, sam, box)

    r = await _voice(client, sam, home_id, auto_id, on=True, confirm=True, pin=PIN)
    assert r.status_code == 200 and r.json()["voice"] is True and PIN not in r.text
    ran, asked = await _said_yes(box, automations.said(mel.id, SAID))
    assert ran and asked == [{"entity": "lock.front", "action": "unlock", "value": None}]
    await _settled(db, auto_id)
    done, asked = await _said_yes(box, HomeAutomationTool().run(_ctx(db, sam), {"name": "let me in"}))
    assert asked[0]["action"] == "unlock" and done.content.startswith("Done")
    await _settled(db, auto_id)
    # A loose match still never does, and nor does a locked phone.
    with pytest.raises(ToolError):
        await HomeAutomationTool().run(_ctx(db, sam), {"name": "let"})
    assert await automations.said(sam.id, SAID, locked=True) == (False, automations.LOCKED)
    ctx = _ctx(db, sam)
    ctx.turn = {**(ctx.turn or {}), "talk": {"locked": True}}
    with pytest.raises(ToolError, match="Unlock your phone"):
        await HomeAutomationTool().run(ctx, {"name": "Let me in"})
    assert _quiet(box)
    # Off again needs nothing.
    assert (await _voice(client, sam, home_id, auto_id, on=False)).json()["voice"] is False
    await _refused(db, sam, box)
    await box.hang_up()


@pytest.mark.parametrize("change", ["steps", "name", "phrases", "pin off", "pin new"])
async def test_it_is_off_again_when_what_was_agreed_to_changes(user, client, db, change):  # noqa: F811
    await _turn(client, user)
    prepared, home_id, box, auto_id, graph = await _let_me_in(client, user)
    assert (await _voice(client, user, home_id, auto_id, on=True, confirm=True, pin=PIN)).status_code == 200
    # Moving a step about, or switching it off and on, changes nothing.
    graph["nodes"][1]["position"] = {"x": 9, "y": 9}
    assert (await _save(client, user, home_id, auto_id, graph=graph)).json()["voice"] is True
    if change == "steps":
        more = _chain(_asked(), _light("l", prepared), _node("a", "home.device", box=prepared["box"]["id"], entity="lock.front", action="unlock"))
        r = await _save(client, user, home_id, auto_id, graph=more, pin=PIN)
    elif change == "name":
        r = await _save(client, user, home_id, auto_id, name="Let me in now", pin=PIN)
    elif change == "phrases":
        r = await _save(client, user, home_id, auto_id, phrases=["let me in", "open up"], pin=PIN)
    elif change == "pin off":
        r = await client.post(f"/api/home/{home_id}/pin/off", headers=_hdr(user), json={"current": PIN})
    else:
        r = await client.put(f"/api/home/{home_id}/pin", headers=_hdr(user), json={"pin": "9999", "current": PIN})
    assert r.status_code == 200, r.text
    if change != "pin new":  # (a changed PIN is the same person knowing it)
        assert await _kept(db, auto_id) is None
        shown = (await client.get(f"/api/home/{home_id}/automations/{auto_id}", headers=_hdr(user))).json()
        assert shown["voice"] is False
        from app.home import automations

        assert (await automations.said(user.id, SAID))[0] is False
        assert _quiet(box)
    await box.hang_up()


async def test_one_that_opens_nothing_needs_no_switch(user, client, db):  # noqa: F811
    from app.home import automations

    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, ALL)
    await _set(client, user, home_id)
    made = await _make(client, user, home_id, "Movie time")
    assert (await _save(client, user, home_id, made["id"], graph=_chain(_asked(), _light("a", prepared)), phrases=["movie time"])).status_code == 200
    r = await _voice(client, user, home_id, made["id"], on=True, confirm=True, pin=PIN)
    assert r.status_code == 409 and "already works" in r.json()["detail"]
    ran, asked = await _said_yes(box, automations.said(user.id, "movie time"))
    assert ran and asked[0]["entity"] == "light.lamp"
    await box.hang_up()


async def test_a_device_marked_a_door_later_stops_the_phrase_at_once(user, client, db):  # noqa: F811
    """It was let be started by voice for the lock; now it also opens the
    gate that was a plain switch when it was saved."""
    from app.home import automations

    gate = {"id": "switch.gate", "domain": "switch", "name": "Gate", "state": "off", "area": "hall"}
    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, [*ALL, gate])
    await _set(client, user, home_id)
    made = await _make(client, user, home_id, "Let me in")
    b = prepared["box"]["id"]
    graph = _chain(_asked(), _node("a", "home.device", box=b, entity="switch.gate", action="turn_on", name="Gate"))
    assert (await _save(client, user, home_id, made["id"], graph=graph, phrases=["let me in"])).status_code == 200
    ran, asked = await _said_yes(box, automations.said(user.id, SAID))
    assert ran and asked[0]["entity"] == "switch.gate"
    await _settled(db, made["id"])
    assert (await client.put(f"/api/home/{home_id}/boxes/{b}/door", headers=_hdr(user), json={"entity_id": "switch.gate", "on": True})).status_code == 200
    ok, _words = await automations.said(user.id, SAID)
    assert ok is False and _quiet(box)
    # From the Run button it doesn't go either, until it's saved with the PIN.
    run = f"/api/home/{home_id}/automations/{made['id']}/run"
    assert (await client.post(run, headers=_hdr(user))).status_code == 428
    r = await client.post(run, headers=_hdr(user), json={"confirm": True})
    runs = await _settled(db, made["id"])
    assert "isn't allowed" in r.text or runs[-1].status == "failed"
    assert _quiet(box)
    await box.hang_up()
