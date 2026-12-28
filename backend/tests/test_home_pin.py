"""The home's PIN (``app/home/pin.py``) and Undo (``undo.py``): what unlocks
or opens is asked for on the server, whichever way it's asked, and nothing
puts a door back open."""
from __future__ import annotations

import asyncio
import uuid

import pytest

from tests.test_home import _answer, client  # noqa: F401
from tests.test_home_assistant import ALL, BENCH, CEILING, GARAGE, LOCK, MOVIE, _ctx, _home, _quiet
from tests.test_home_auto import _asked, _chain, _light, _make, _node, _save, _settled
from tests.test_home_manage import _add
from tests.test_maps_timeline import _hdr, _other

PIN = "2580"


OLD_BOX_SCENE = {k: v for k, v in MOVIE.items() if k != "x"}  # a box that doesn't say what its scenes set


def _scene(**x):
    return {**MOVIE, "x": x}


def _plain():
    """Everything, with a scene that says it opens nothing."""
    return [e for e in ALL if e is not MOVIE] + [_scene(opens=False, sets=["light.bench", "light.ceiling"])]


async def _set(client, who, home_id, pin=PIN, **more):  # noqa: F811
    return await client.put(f"/api/home/{home_id}/pin", headers=_hdr(who), json={"pin": pin, **more})


async def _act(client, who, home_id, prepared, entity, action, **more):  # noqa: F811
    return await client.post(f"/api/home/{home_id}/act", headers=_hdr(who), json={"box_id": prepared["box"]["id"], "entity_id": entity, "action": action, **more})


async def _turn(client, who):  # noqa: F811
    await client.patch("/api/admin/home/settings", headers=_hdr(who), json={"enabled": True})


async def _said_yes(box, call, n=1):
    """``call`` while the box says yes to ``n`` things; the answer, and what it was asked."""
    side = asyncio.create_task(_answer(box, n=n))
    try:
        r = await call
    except BaseException:
        side.cancel()
        raise
    return r, [a["args"] for a in await asyncio.wait_for(side, 5)]


async def _forget_waits(db, *, wrong=None):
    from sqlalchemy import delete, update

    from app.home.models import HomePinTry

    if wrong is None:
        await db.execute(delete(HomePinTry))
    else:
        await db.execute(update(HomePinTry).values(wait_until=None))
    await db.commit()


# ------------------------------------------------------------------ setting it


async def test_who_sets_the_pin_and_what_is_kept_of_it(user, client, db, caplog):  # noqa: F811
    from sqlalchemy import text

    await _turn(client, user)
    sam, mel, out = [await _other(db) for _ in range(3)]
    prepared, home_id, box, task = await _home(client, user, sam)
    await _add(client, sam, home_id, mel)

    # Off to begin with. A member is told whether there is one, and can't set it; an outsider learns nothing.
    assert (await client.get(f"/api/home/{home_id}/pin", headers=_hdr(mel))).json()["set"] is False
    assert (await _set(client, mel, home_id)).status_code == 403
    for stranger in (out, user):
        assert (await client.get(f"/api/home/{home_id}/pin", headers=_hdr(stranger))).status_code == 404
        assert (await _set(client, stranger, home_id)).status_code == 404
        assert (await client.post(f"/api/home/{home_id}/pin/off", headers=_hdr(stranger), json={})).status_code == 404
    for bad in ("", "123", "123456789", "12a4", "12 4", "١٢٣٤"):
        assert (await _set(client, sam, home_id, bad)).status_code == 422, bad
    r = await _set(client, sam, home_id)
    assert r.status_code == 200 and r.json() == {"set": True}
    assert (await client.get(f"/api/home/{home_id}/state", headers=_hdr(mel))).json()["pin"] is True

    # Kept only as a slow hash, and said to nobody.
    row = (await db.execute(text("select pin_hash from home_pins"))).scalar_one()
    assert row.startswith("$2") and PIN not in row
    for path in ("/api/home", f"/api/home/{home_id}/state", f"/api/home/{home_id}/pin"):
        said = (await client.get(path, headers=_hdr(sam))).text
        assert row not in said and "pin_hash" not in said
    assert PIN not in caplog.text

    # Changing it and turning it off need the one there is.
    assert (await _set(client, sam, home_id, "9999")).status_code == 428
    assert (await _set(client, sam, home_id, "9999", current="1111")).status_code == 403
    assert (await client.post(f"/api/home/{home_id}/pin/off", headers=_hdr(sam), json={})).status_code == 428
    assert (await _set(client, sam, home_id, "9999", current=PIN)).status_code == 200
    assert (await client.post(f"/api/home/{home_id}/pin/off", headers=_hdr(sam), json={"current": PIN})).status_code == 403
    assert (await client.post(f"/api/home/{home_id}/pin/off", headers=_hdr(sam), json={"current": "9999"})).json() == {"set": False}
    assert (await client.get(f"/api/home/{home_id}/state", headers=_hdr(sam))).json()["pin"] is False
    await box.hang_up()
    await task


async def test_a_forgotten_pin_is_replaced_with_the_persons_own_password(user, client, db):  # noqa: F811
    from app.auth.utils import hash_password

    await _turn(client, user)
    sam = await _other(db)
    prepared, home_id, box, task = await _home(client, user, sam)
    assert (await _set(client, sam, home_id)).status_code == 200
    sam.password_hash = hash_password("a long enough one")
    await db.commit()
    assert (await client.get(f"/api/home/{home_id}/pin", headers=_hdr(sam))).json() == {"set": True, "forgot": "password"}
    assert (await _set(client, sam, home_id, "4444", proof="not it")).status_code == 403
    assert (await _set(client, sam, home_id, "4444", proof="a long enough one")).status_code == 200
    # An account that only signs in somewhere else has no such way back.
    sam.password_hash = "!"
    await db.commit()
    assert (await client.get(f"/api/home/{home_id}/pin", headers=_hdr(sam))).json()["forgot"] is None
    assert (await _set(client, sam, home_id, "5555", proof="!")).status_code == 403
    await box.hang_up()
    await task


# ------------------------------------------------------------------ on the page


async def test_unlocking_and_opening_need_it_and_locking_never_does(user, client, db):  # noqa: F811
    await _turn(client, user)
    prepared, home_id, box, task = await _home(client, user, user, _plain())

    # No PIN: "are you sure?" is all it takes, as before.
    assert (await _act(client, user, home_id, prepared, "lock.front", "unlock")).status_code == 428
    r, _ = await _said_yes(box, _act(client, user, home_id, prepared, "lock.front", "unlock", confirm=True))
    assert r.status_code == 200

    assert (await _set(client, user, home_id)).status_code == 200
    for entity, action in (("lock.front", "unlock"), ("cover.garage", "open")):
        r = await _act(client, user, home_id, prepared, entity, action, confirm=True)
        assert r.status_code == 428 and "PIN" in r.json()["detail"]
        # The PIN alone isn't "I'm sure": the page always sends both.
        assert (await _act(client, user, home_id, prepared, entity, action, pin=PIN)).status_code == 428
        r = await _act(client, user, home_id, prepared, entity, action, confirm=True, pin="0000")
        assert r.status_code == 403 and "4 tries left" in r.json()["detail"]
        assert _quiet(box), "the box was asked"
        r, asked = await _said_yes(box, _act(client, user, home_id, prepared, entity, action, confirm=True, pin=PIN))
        assert r.status_code == 200 and asked == [{"entity": entity, "action": action, "value": None}]
    # Locking, closing, and everything else: never.
    for entity, action in (("lock.front", "lock"), ("cover.garage", "close"), ("light.bench", "turn_off"), ("scene.movie", "run")):
        r, asked = await _said_yes(box, _act(client, user, home_id, prepared, entity, action))
        assert r.status_code == 200 and asked[0]["entity"] == entity
    await box.hang_up()
    await task


async def test_wrong_guesses_run_out_and_the_right_one_doesnt_jump_the_wait(user, client, db):  # noqa: F811
    from sqlalchemy import select

    from app.home.models import HomePinTry

    await _turn(client, user)
    sam, mel = await _other(db), await _other(db)
    prepared, home_id, box, task = await _home(client, user, sam)
    await _add(client, sam, home_id, mel)
    await _set(client, sam, home_id)

    async def guess(who, pin) -> int:
        return (await _act(client, who, home_id, prepared, "lock.front", "unlock", confirm=True, pin=pin)).status_code

    assert [await guess(mel, "0000") for _ in range(5)] == [403, 403, 403, 403, 429]
    # Waiting, even the right one is refused: or it could be guessed at any speed.
    r = await _act(client, mel, home_id, prepared, "lock.front", "unlock", confirm=True, pin=PIN)
    assert r.status_code == 429 and "Try again in 1 minute." in r.json()["detail"]
    assert _quiet(box)
    # The wait is hers alone, and each one after it is longer.
    r, _ = await _said_yes(box, _act(client, sam, home_id, prepared, "lock.front", "unlock", confirm=True, pin=PIN))
    assert r.status_code == 200
    for minutes in (5, 15, 60, 60):
        await _forget_waits(db, wrong="kept")
        r = await _act(client, mel, home_id, prepared, "lock.front", "unlock", confirm=True, pin="0000")
        assert r.status_code == 429 and f"in {minutes} minutes" in r.json()["detail"], r.text
    # A right one, when it's allowed again, clears the slate.
    await _forget_waits(db, wrong="kept")
    r, _ = await _said_yes(box, _act(client, mel, home_id, prepared, "lock.front", "unlock", confirm=True, pin=PIN))
    assert r.status_code == 200
    assert (await db.execute(select(HomePinTry))).first() is None
    # Something that can't be a PIN is a slip, not a guess.
    assert [await guess(mel, "12") for _ in range(8)] == [403] * 8
    await box.hang_up()
    await task


async def test_a_burst_of_guesses_is_counted_one_by_one(user, client, db):  # noqa: F811
    await _turn(client, user)
    prepared, home_id, box, task = await _home(client, user, user)
    await _set(client, user, home_id)
    got = await asyncio.gather(*(_act(client, user, home_id, prepared, "lock.front", "unlock", confirm=True, pin=f"{n:04d}") for n in range(20)))
    codes = sorted(r.status_code for r in got)
    assert codes == [403] * 4 + [429] * 16
    await box.hang_up()
    await task


async def test_a_scene_that_could_open_something_is_treated_as_opening_it(user, client, db):  # noqa: F811
    from app.home import assistant

    await _turn(client, user)
    # One that says it does; and one on an older box that doesn't say, in a home with a lock.
    for scene in (_scene(opens=True), OLD_BOX_SCENE):
        prepared, home_id, box, task = await _home(client, user, user, [BENCH, LOCK, scene])
        shown = next(e for e in (await client.get(f"/api/home/{home_id}/state", headers=_hdr(user))).json()["entities"] if e["id"] == "scene.movie")
        assert shown["careful"] is True
        assert (await _act(client, user, home_id, prepared, "scene.movie", "run")).status_code == 428
        await _set(client, user, home_id)
        assert (await _act(client, user, home_id, prepared, "scene.movie", "run", confirm=True)).status_code == 428
        r, _ = await _said_yes(box, _act(client, user, home_id, prepared, "scene.movie", "run", confirm=True, pin=PIN))
        assert r.status_code == 200
        # Not from the assistant, whatever it's told.
        dev = next(d for d in await assistant.devices_for(db, user.id) if d["id"] == "scene.movie" and str(d["box_id"]) == prepared["box"]["id"])
        await db.commit()
        with pytest.raises(assistant.CantDo):
            await assistant.act(dev, "run")
        await box.hang_up()
        await task
    # No lock and no entrance: an older box's scenes are just scenes.
    prepared, home_id, box, task = await _home(client, user, user, [BENCH, OLD_BOX_SCENE])
    r, _ = await _said_yes(box, _act(client, user, home_id, prepared, "scene.movie", "run"))
    assert r.status_code == 200
    await box.hang_up()
    await task


# ------------------------------------------------------------------ automations


async def test_an_automation_opens_only_what_was_allowed_with_the_pin(user, client, db):  # noqa: F811
    from sqlalchemy import select

    from app.home import automations
    from app.tasks.models import Task

    await _turn(client, user)
    sam, mel = await _other(db), await _other(db)
    prepared, home_id, box, task = await _home(client, user, sam, ALL)
    await _add(client, sam, home_id, mel)
    b = prepared["box"]["id"]
    made = await _make(client, sam, home_id, "Let me in")

    def flow(action="unlock", entity="lock.front"):
        return _chain(_asked(), _node("a", "home.device", box=b, entity=entity, action=action))

    # Locking and closing: always, with or without a PIN.
    assert (await _save(client, sam, home_id, made["id"], graph=flow("lock"))).status_code == 200
    assert (await _save(client, sam, home_id, made["id"], graph=flow("close", "cover.garage"))).status_code == 200
    assert (await client.get(f"/api/home/{home_id}/automations", headers=_hdr(sam))).json()["automations"][0]["opens"] is False
    # Unlocking: not without a PIN in the home, then not without typing it.
    r = await _save(client, sam, home_id, made["id"], graph=flow())
    assert r.status_code == 422 and "PIN" in r.json()["detail"]
    await _set(client, sam, home_id)
    assert (await _save(client, sam, home_id, made["id"], graph=flow())).status_code == 428
    assert (await _save(client, sam, home_id, made["id"], graph=flow(), pin="0000")).status_code == 403
    r = await _save(client, sam, home_id, made["id"], graph=flow(), phrases=["let me in"], pin=PIN)
    assert r.status_code == 200 and r.json()["opens"] is True and PIN not in r.text

    # Moving a step about, or switching it off and on, allows nothing new.
    moved = flow()
    moved["nodes"][1]["position"] = {"x": 300, "y": 20}
    assert (await _save(client, sam, home_id, made["id"], graph=moved, phrases=["Let me in!"], name="Let me in")).status_code == 200
    assert (await _save(client, sam, home_id, made["id"], enabled=False)).status_code == 200
    assert (await _save(client, sam, home_id, made["id"], enabled=True)).status_code == 200
    # A new way of starting it does: what it answers to, its name, what's in it.
    assert (await _save(client, sam, home_id, made["id"], phrases=["hello there"])).status_code == 428
    assert (await _save(client, sam, home_id, made["id"], name="Goodnight")).status_code == 428
    more = _chain(_asked(), _light("l", prepared), _node("a", "home.device", box=b, entity="lock.front", action="unlock"))
    assert (await _save(client, sam, home_id, made["id"], graph=more)).status_code == 428

    # Anyone in the home may run it: from the page, once they've said they're sure...
    run = f"/api/home/{home_id}/automations/{made['id']}/run"
    assert (await client.post(run, headers=_hdr(mel))).status_code == 428
    r, asked = await _said_yes(box, client.post(run, headers=_hdr(mel), json={"confirm": True}))
    assert r.status_code == 200 and asked == [{"entity": "lock.front", "action": "unlock", "value": None}]
    # ...or by its phrase, exactly.
    r, asked = await _said_yes(box, automations.said(mel.id, "Hey Promptly, let me in please"))
    assert asked[0]["action"] == "unlock" and r
    await _settled(db, made["id"])
    # Said to a locked phone it opens nothing: whoever is near one can talk to it.
    assert await automations.said(mel.id, "let me in please", locked=True) == (False, automations.LOCKED)
    assert _quiet(box)

    # With the PIN gone, so is the permission; a new PIN doesn't bring it back.
    assert (await client.post(f"/api/home/{home_id}/pin/off", headers=_hdr(sam), json={"current": PIN})).status_code == 200
    row = (await db.execute(select(Task).where(Task.id == uuid.UUID(made["id"])).execution_options(populate_existing=True))).scalar_one()
    assert row.home_opens is None
    await _set(client, sam, home_id, "7777")
    r = await client.post(run, headers=_hdr(mel), json={"confirm": True})
    runs = await _settled(db, made["id"])
    assert runs[-1].status == "failed" and _quiet(box)
    assert (await _save(client, sam, home_id, made["id"], graph=flow())).status_code == 428
    await box.hang_up()
    await task


async def test_a_loose_name_never_runs_one_that_opens_something(user, client, db):  # noqa: F811
    from app.chat.tools.base import ToolError
    from app.chat.tools.home import HomeAutomationTool

    await _turn(client, user)
    prepared, home_id, box, task = await _home(client, user, user, ALL)
    await _set(client, user, home_id)
    made = await _make(client, user, home_id, "Open up for the cleaner")
    graph = _chain(_asked(), _node("a", "home.device", box=prepared["box"]["id"], entity="cover.garage", action="open"))
    assert (await _save(client, user, home_id, made["id"], graph=graph, pin=PIN)).status_code == 200
    with pytest.raises(ToolError):
        await HomeAutomationTool().run(_ctx(db, user), {"name": "cleaner"})
    assert _quiet(box)
    # Its whole name would, but not from a locked phone.
    ctx = _ctx(db, user)
    ctx.turn = {**(ctx.turn or {}), "talk": {"locked": True}}
    with pytest.raises(ToolError, match="Unlock your phone"):
        await HomeAutomationTool().run(ctx, {"name": "Open up for the cleaner"})
    assert _quiet(box)
    await box.hang_up()
    await task


# ------------------------------------------------------------------ undo, and a room as one


async def test_undo_puts_lights_back_and_nothing_else(user, client, db):  # noqa: F811
    await _turn(client, user)
    sam, mel = await _other(db), await _other(db)
    plug = {"id": "switch.plug", "domain": "switch", "name": "Plug", "state": "on", "cls": "outlet"}
    gate = {"id": "switch.gate", "domain": "switch", "name": "Gate relay", "state": "on"}
    unlocked = {**LOCK, "state": "unlocked"}
    warm = {**BENCH, "x": {"k": 2700, "rgb": [255, 170, 90]}}
    sets = ["light.bench", "light.ceiling", "switch.plug", "switch.gate", "lock.front", "cover.garage"]
    prepared, home_id, box, task = await _home(client, user, sam, [warm, CEILING, plug, gate, unlocked, {**GARAGE, "state": "open"}, _scene(opens=True, sets=sets)])
    await _add(client, sam, home_id, mel)
    r, _ = await _said_yes(box, _act(client, sam, home_id, prepared, "scene.movie", "run", confirm=True))
    token = r.json()["undo"]
    # The scene dims the bench, lights the ceiling, and locks and closes up.
    for e in ({**warm, "bri": 10}, {**CEILING, "state": "on", "bri": 5}, {**plug, "state": "off"}, {**gate, "state": "off"}, LOCK, GARAGE):
        await box.say({"t": "state", "e": e})
    from app.home import relay

    for _ in range(100):
        if relay.link(uuid.UUID(prepared["box"]["id"])).entities["cover.garage"]["state"] == "closed":
            break
        await asyncio.sleep(0.02)
    undo = f"/api/home/{home_id}/undo"
    # Only the person who did it, and only once.
    assert (await client.post(undo, headers=_hdr(mel), json={"token": token})).status_code == 410
    assert (await client.post(undo, headers=_hdr(user), json={"token": token})).status_code == 404
    r, asked = await _said_yes(box, client.post(undo, headers=_hdr(sam), json={"token": token}), n=3)
    assert r.json() == {"ok": True, "put_back": 3, "failed": 0}
    assert sorted(asked, key=lambda a: a["entity"]) == [
        {"entity": "light.bench", "action": "set", "value": {"bri": 80, "k": 2700}},
        {"entity": "light.ceiling", "action": "turn_off", "value": None},
        {"entity": "switch.plug", "action": "turn_on", "value": None},
    ]
    assert (await client.post(undo, headers=_hdr(sam), json={"token": token})).status_code == 410
    assert _quiet(box)
    await box.hang_up()
    await task


async def test_a_room_dims_in_one_request_or_light_by_light_on_an_older_box(user, client, db):  # noqa: F811
    await _turn(client, user)
    prepared, home_id, box, task = await _home(client, user, user, [BENCH, CEILING])
    url = f"/api/home/{home_id}/boxes/{prepared['box']['id']}/rooms/kitchen/lights"
    r, asked = await _said_yes(box, client.post(url, headers=_hdr(user), json={"bri": 40}))
    assert r.status_code == 200 and r.json()["undo"] and asked == [{"area": "kitchen", "bri": 40}]
    for bad in ({}, {"bri": 0}, {"bri": 101}):
        assert (await client.post(url, headers=_hdr(user), json=bad)).status_code == 422
    assert (await client.post(url.replace("kitchen", "attic"), headers=_hdr(user), json={"bri": 40})).status_code == 404

    # An older box doesn't know how: only the light that's on is dimmed.
    call = asyncio.create_task(client.post(url, headers=_hdr(user), json={"bri": 25}))
    ask = await box.hear("req")
    await box.say({"t": "res", "id": ask["id"], "ok": False, "error": "This box doesn't know how to do that yet. It may need updating."})
    asked = await _answer(box)
    assert asked[0]["args"] == {"entity": "light.bench", "action": "set", "value": {"bri": 25}}
    assert (await call).status_code == 200
    # Everything off: one request for the room.
    r, asked = await _said_yes(box, client.post(f"/api/home/{home_id}/lights/off", headers=_hdr(user)))
    assert r.json()["undo"] and asked == [{"area": "kitchen", "action": "turn_off"}]
    await box.hang_up()
    await task


# ------------------------------------------------------------------ since when


def test_when_it_last_changed_survives_restarts_and_says_nothing_it_doesnt_know():
    from app.home import relay

    live = relay.Link(ws=None, box_id=uuid.uuid4(), home_id=uuid.uuid4())

    def step(old, state, at=None):
        new = {"id": "lock.front", "state": state, **({"at": at} if at else {})}
        relay.since(live, old, new)
        return new

    then = 1_790_000_000
    locked = step(None, "locked", then)
    assert locked["at"] == then
    # Home Assistant restarted, so the box doesn't know: we do.
    assert step(locked, "locked")["at"] == then
    # It went away and came back as it was, then came back changed.
    gone = step(locked, "unavailable", then + 50)
    assert gone["at"] == then + 50  # not answering since then
    assert step(gone, "locked", then + 60)["at"] == then
    gone = step(locked, "unavailable", then + 50)
    assert "at" not in step(gone, "unlocked", then + 60)
    # Changed while we watched.
    assert step(locked, "unlocked", then + 90)["at"] == then + 90
    assert "at" not in step(None, "locked")
