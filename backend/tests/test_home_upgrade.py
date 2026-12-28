"""The update that takes the built-in Home Assistant out (from v0.71.0): the
home, its members, everyone's page and the automations stay; the old box and
what it said about its devices go; and connecting your own brings the page
back without the old permissions."""
from __future__ import annotations

import asyncio
import json
import uuid

from sqlalchemy import text

from tests.test_home import FakeBox, _connect, client  # noqa: F401
from tests.test_home_assistant import ALL, AREAS, _home, _quiet
from tests.test_home_auto import _asked, _chain, _light, _make, _node, _save, _settled
from tests.test_home_layout import _w
from tests.test_home_manage import _add
from tests.test_home_pin import PIN, _set, _turn
from tests.test_maps_timeline import _hdr, _other


async def _alembic(what: str, to: str) -> None:
    from alembic import command
    from app.bootstrap import _alembic_cfg
    from app.database import engine

    await engine.dispose()
    await asyncio.to_thread(getattr(command, what), _alembic_cfg(), to)
    await engine.dispose()


async def test_what_people_had_stays_and_the_old_box_goes(user, client, db):  # noqa: F811
    await _turn(client, user)
    sam, mel = await _other(db), await _other(db)
    prepared, home_id, box = await _home(client, sam, ALL)
    old = prepared["box"]["id"]
    await _add(client, sam, home_id, mel)
    await _set(client, sam, home_id)
    lamp = await _make(client, sam, home_id, "Movie time")
    assert (await _save(client, sam, home_id, lamp["id"], graph=_chain(_asked(), _light("a", prepared)), phrases=["movie time"])).status_code == 200
    door = await _make(client, sam, home_id, "Let me in")
    opens = _chain(_asked(), _node("a", "home.device", box=old, entity="lock.front", action="unlock", name="Front door"))
    assert (await _save(client, sam, home_id, door["id"], graph=opens, phrases=["let me in"], pin=PIN)).status_code == 200
    widgets = [_w(1, key=f"{old}/light.lamp"), _w(2, title="Mine")]
    assert (await client.put(f"/api/home/{home_id}/layout", headers=_hdr(sam), json={"widgets": widgets})).status_code == 200
    await box.hang_up()

    # Back to how v0.71.0 kept it, with its built-in box.
    await _alembic("downgrade", "0510_suggestions")
    await db.execute(
        text("INSERT INTO home_boxes (id, label, name, key_hash, home_id, claimed_by, claimed_at, version, snapshot) VALUES (:i, 'This server', 'Home', 'built-in', :h, :u, now(), '1.9.0', cast(:s as jsonb))"),
        {"i": old, "h": home_id, "u": sam.id, "s": json.dumps({"areas": AREAS, "entities": ALL})},
    )
    # And a prepared one nobody had used.
    await db.execute(text("INSERT INTO home_boxes (id, key_hash) VALUES (:i, 'spare')"), {"i": uuid.uuid4()})
    await db.commit()
    await _alembic("upgrade", "head")

    assert (await db.execute(text("SELECT count(*) FROM home_boxes"))).scalar_one() == 0
    await db.commit()
    for who in (sam, mel):
        home = (await client.get("/api/home", headers=_hdr(who))).json()["homes"][0]
        assert home["id"] == home_id and home["boxes"] == [] and home["entities"] == [] and home["areas"] == []
        assert {m["id"]: m["role"] for m in home["members"]} == {str(sam.id): "owner", str(mel.id): "member"}
    assert (await client.get(f"/api/home/{home_id}/layout", headers=_hdr(sam))).json()["widgets"] == widgets
    listed = (await client.get(f"/api/home/{home_id}/automations", headers=_hdr(sam))).json()
    assert {a["name"] for a in listed["automations"]} == {"Movie time", "Let me in"}

    # They don't run, and say so; not by voice either.
    from app.home import automations

    async def tried(auto_id):
        r = await client.post(f"/api/home/{home_id}/automations/{auto_id}/run", headers=_hdr(sam), json={"confirm": True})
        runs = await _settled(db, auto_id)
        return r, runs[-1] if runs else None

    r, run = await tried(lamp["id"])
    assert "isn't in this home any more" in f"{r.text} {run.error if run else ''}"
    assert (await automations.said(sam.id, "let me in"))[0] is False

    # Their own, connected: the old ones still don't point at it, even with the very same ids.
    fresh, _ = await _connect(client, sam, home_id)
    box = FakeBox(fresh["box"]["id"], home_id)
    await box.dial()
    await box.say({"t": "snapshot", "areas": AREAS, "entities": ALL})
    assert fresh["box"]["id"] != old
    listed = (await client.get(f"/api/home/{home_id}/automations", headers=_hdr(sam))).json()["automations"]
    assert all(len(a["missing"]) == 1 for a in listed) and ["Front door"] in [a["missing"] for a in listed]
    r, run = await tried(lamp["id"])
    assert "isn't in this home any more" in f"{r.text} {run.error if run else ''}"
    # Pointed at the new lamp, it goes; what opened something needs the PIN again.
    assert (await _save(client, sam, home_id, lamp["id"], graph=_chain(_asked(), _light("a", fresh)))).status_code == 200
    assert (await client.get(f"/api/home/{home_id}/automations/{lamp['id']}", headers=_hdr(sam))).json()["missing"] == []
    again = json.loads(json.dumps(opens).replace(old, fresh["box"]["id"]))
    r = await _save(client, sam, home_id, door["id"], graph=again, pin=PIN)
    assert r.status_code == 422 and "PIN" in r.json()["detail"]  # there was none in v0.71.0
    await _set(client, sam, home_id)
    r = await _save(client, sam, home_id, door["id"], graph=again)
    assert r.status_code == 428 and "PIN" in r.json()["detail"]
    assert _quiet(box)
    assert (await _save(client, sam, home_id, door["id"], graph=again, pin=PIN)).status_code == 200
    assert (await client.delete(f"/api/home/{home_id}/automations/{door['id']}", headers=_hdr(sam))).status_code in (200, 204)
    await box.hang_up()
