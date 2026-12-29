"""The Macros widget: the usual meal for this time, logged from the home
screen without opening the app, once, and taken back."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from app.items import service
from app.items.registry import get_spec
from tests.test_items_framework import _other
from tests.test_notes_core import client, live, mk_user, pushes  # noqa: F401
from tests.test_notes_widgets_api import _device
from tests.test_widgets_apps import _file


async def _diary(db, user) -> tuple[str, datetime]:
    """Had the same thing at this time on each of the last days."""
    now = service.make_context(db, user, None, get_spec("meals"))
    days = {}
    for n in range(1, 11):
        d = (now.today - timedelta(days=n)).isoformat()
        days[d] = {"entries": [{"id": f"e{n}{i}", "group": f"g{n}", "slot": "lunch", "name": name, "time": f"{now.now:%H:%M}", "n": {"kcal": 200}} for i, name in enumerate(("Rice", "Beans"))]}
    return str(await _file(db, user, "meals", {"days": days})), now.now


async def test_the_usual_meal_from_the_home_screen(client, db):  # noqa: F811
    from app.widgets import glance

    ann, bob = await mk_user(db, "ann"), await _other(db, role="admin")
    auth = await _device(db, ann, ["widgets"])
    fid, now = await _diary(db, ann)
    got = (await glance.build(db, ann, ["macros"], datetime.now(timezone.utc)))["macros"]
    assert got["usual"]["name"] == "Rice and beans" and got["usual"]["why"] == "Your usual lunch" and got["usual"]["kcal"] == 400 and got["file_id"] == fid
    key = got["usual"]["key"]

    async def tap(who=auth, cid=None, **body):
        return await client.post("/api/widgets/macros/log", json={"client_id": cid or str(uuid.uuid4()), "file_id": fid, **body}, auth=who)

    same = str(uuid.uuid4())
    r = await tap(key=key, cid=same)
    assert r.status_code == 200 and r.json()["result"] == "Logged Rice and beans to Lunch today: 400 calories", r.text
    assert (await tap(key=key, cid=same)).json()["replayed"]
    assert (await tap(key=key)).status_code == 422  # it isn't waiting any more: never twice
    got = (await glance.build(db, ann, ["macros"], datetime.now(timezone.utc)))["macros"]
    assert got["kcal"] == 400 and got["usual"] is None
    assert (await tap(undo=r.json()["group"])).status_code == 200
    got = (await glance.build(db, ann, ["macros"], datetime.now(timezone.utc)))["macros"]
    assert got["kcal"] == 0 and got["usual"]["key"] == key

    assert (await tap()).status_code == 422
    assert (await tap(await _device(db, bob, ["widgets"]), key=key)).status_code == 404  # an admin's phone neither
    assert (await tap(await _device(db, ann, ["upload"]), key=key)).status_code == 403


async def test_a_tap_that_arrives_late_counts_for_then(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    auth = await _device(db, ann, ["widgets"])
    fid, now = await _diary(db, ann)
    # Tapped yesterday, on a day whose lunch was missing.
    row, doc, _ = await service.load(db, ann, uuid.UUID(fid), need="edit", lock=True)
    data = dict(doc.data)
    yesterday = (service.make_context(db, ann, None, get_spec("meals")).today - timedelta(days=1)).isoformat()
    data["days"] = {d: x for d, x in data["days"].items() if d != yesterday}
    await service.save_data(db, ann, row, doc, data, base_revision=None)
    await db.commit()
    key = "habit:lunch:f:bean|rice"
    r = await client.post("/api/widgets/macros/log", json={"client_id": str(uuid.uuid4()), "file_id": fid, "key": key, "at": (now - timedelta(days=1)).isoformat()}, auth=auth)
    assert r.status_code == 200, r.text
    uid = ann.id
    from app.database import SessionLocal

    async with SessionLocal() as fresh:
        _, doc, _ = await service.load(fresh, await fresh.get(type(ann), uid), uuid.UUID(fid))
    assert len(doc.data["days"][yesterday]["entries"]) == 2
