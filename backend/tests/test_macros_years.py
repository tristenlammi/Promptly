"""Years of days in Macros (app/items/parts.py): the older months are kept
apart, so one more line takes the same work after five years as after five
months, and nothing anybody sees is any different."""
from __future__ import annotations

import json
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import event, func, select, text

from app.items import parts, service
from app.items.kinds.meals import SPEC
from app.items.kinds.meals.models import MealsData, hydrate
from app.items.models import ItemPart
from app.items.service import FileVersion
from tests.test_macros_instant import MEALS
from tests.test_notes_core import H, client, live, pushes  # noqa: F401

UTC_TODAY = datetime.now(timezone.utc).date()

def ago(n: int) -> str:
    return (UTC_TODAY - timedelta(days=n)).isoformat()

def diary(days: int, **more) -> dict:
    """``days`` days up to yesterday, three things a day, all told apart."""

    def day(n: int) -> dict:
        one = {"id": f"e{n}a", "name": "Eggs", "slot": "breakfast", "n": {"kcal": 150 + n % 7, "protein": 12}, "group": f"g{n}", "meal_id": "m_b", "meal_name": "Usual breakfast"}
        return {"entries": [one, {**one, "id": f"e{n}b", "name": "Toast", "n": {"kcal": 90}}, {"id": f"e{n}c", "name": f"Soup {n % 30}", "slot": "dinner", "n": {"kcal": 400, "protein": 20}}], "water_ml": 500 + n}

    data = SPEC.validate({"meals": MEALS, "days": {ago(n): day(n) for n in range(days, 0, -1)}, **more})
    data["settings"]["reminders"] = False
    return data

async def macros(db, user, days: int) -> uuid.UUID:
    row, _ = await service.open_app(db, user, "meals")
    row, doc, _ = await service.load(db, user, row.id, need="edit", lock=True)
    had = doc.data
    await service.save_data(db, user, row, doc, {**diary(days), "settings": {**had["settings"], "reminders": False}, "profile": had["profile"]}, base_revision=None)
    await db.commit()
    return row.id

async def whole(user, fid) -> dict:
    from app.database import SessionLocal

    async with SessionLocal() as s:
        return (await service.load(s, user, fid))[1].data

@asynccontextmanager
async def last_months(user, fid):
    """The file as the quick paths load it, in a session of its own."""
    from app.database import SessionLocal

    async with SessionLocal() as s:
        doc = (await service.load(s, user, fid, recent=True))[1]
        assert parts.guard(doc.data)
        yield s, doc


async def rows(fid) -> dict[str, str]:
    from app.database import SessionLocal

    async with SessionLocal() as s:
        return {m: str(i) for m, i in (await s.execute(select(ItemPart.month, ItemPart.id).where(ItemPart.file_id == fid, ItemPart.current))).all()}

# ---------------------------------------------------------------- the diary

def test_a_closed_month_is_never_answered_for():
    d = parts.Days({"2026-12-01": 1}, {"2026-01": ("x", 20), "2026-02": ("y", 10)})
    assert d["2026-12-01"] == 1 and d.get("2026-11-30") is None and "2026-03-01" not in d and d and len(d) == 31
    for ask in (
        lambda: d["2026-01-05"], lambda: d.get("2026-01-05"), lambda: "2026-01-05" in d, lambda: d.setdefault("2026-02-01", {}), lambda: d.pop("2026-02-01", None),
        lambda: d.update({"2026-02-01": 1}), lambda: list(d), lambda: d.items(), lambda: d.values(), lambda: d.keys(), lambda: {**d}, lambda: sorted(d), lambda: json.dumps(d), lambda: d == {},
        lambda: parts.since(d, "2026-02-10"), lambda: parts.newest(d, 2),
    ):
        with pytest.raises(parts.NeedsOlder):
            ask()
    assert parts.since(d, "2026-03-01") == ["2026-12-01"] == parts.newest(d, 1) and parts.opened(d) == {"2026-12-01": 1}
    with pytest.raises(parts.NeedsOlder) as e:
        parts.newest(d, 5)
    assert e.value.months == ("2026-02",)
    same = service.copy_of({"days": d})["days"]
    assert same == d and same is not d
    same["2026-12-02"] = 2
    assert "2026-12-02" not in d

async def test_the_file_is_whole_and_its_size_is_that_of_the_whole(db, user):
    fid = await macros(db, user, 300)
    row, doc, _ = await service.load(db, user, fid)
    assert {**doc.data, "days": 0} == {**SPEC.validate(doc.data), "days": 0} and doc.data["days"] == diary(300)["days"] and list(doc.data["days"]) == sorted(doc.data["days"])
    assert row.size_bytes == len(service._serialised(doc.data))
    assert len(doc.kept["days"]) < 125 and len(doc.older) >= 6 and all(d[:7] >= parts.cutoff() for d in doc.kept["days"])
    assert json.loads(service.export_json(row, doc))["data"]["days"] == doc.data["days"]

ACTIONS = [
    ("log_saved_meal", {"meal": "m_c"}), ("log_water", {"ml": 250}), ("log_foods", {"items": [{"name": "Apple", "kcal": 80}]}),
    ("log_foods", {"items": [{"repeat_entry_id": "e250c"}]}), ("log_foods", {"items": [{"name": "Pie", "kcal": 300}], "date": ago(260)}),
    ("edit_entry", {"entry_id": "e200a", "name": "Boiled eggs"}), ("edit_entry", {"entry_id": "e200a", "date": ago(200), "move_to_date": ago(1)}),
    ("change_logged", {"logged": "g220", "servings": 2}), ("change_logged", {"logged": "g3", "times": 0.5}), ("delete_entries", {"entry_ids": ["g210", "e2c"]}),
    ("copy_day", {"from_date": ago(180)}), ("set_day", {"date": ago(240), "note": "A birthday"}), ("save_meal", {"name": "Old soup", "entry_ids": ["e230c"]}),
    ("log_usual", {"slot": "breakfast"}), ("day_summary", {"date": ago(170)}), ("week_summary", {"days": 90, "end_date": ago(60)}), ("estimate_tdee", {}),
    ("top_foods_by_nutrient", {"nutrient": "protein", "days": 200}), ("search_foods", {"query": "soup"}), ("remaining_today", {}),
    ("update_preferences", {"meal_slots": ["Breakfast", "Dinner"]}), ("wave_away", {"key": "habit:x"}),
]

async def test_every_action_does_the_same_as_with_the_whole_file(db, user):
    fid = await macros(db, user, 280)
    _row, doc, _ = await service.load(db, user, fid)
    all_of_it = doc.data
    names = {a.name for a in SPEC.actions}
    for name, args in ACTIONS:
        if name not in names or (name == "day_summary" and "date" not in SPEC.action(name).params.model_fields):
            args = {"date": args.get("date")} if name in names else args
        async with last_months(user, fid) as (s, doc):
            ctx = service.make_context(s, user, fid, SPEC)
            one, two = service.copy_of(all_of_it), service.copy_of(doc.data)
            said = []
            for data in (one, two):
                try:
                    out = await service.run_action(ctx, SPEC, data, name, args)
                    said.append((out.summary, out.result))
                except service.ActionError as e:
                    said.append(str(e))
            assert said[0] == said[1], name
            left = parts.guard(two)
            await parts.open_in(s, two, left[1].closed if left else ())
        assert hydrate(json.loads(json.dumps(one))) == hydrate({**two, "days": dict(two["days"].items())}), name

async def test_text_and_reading_are_the_same(db, user):
    from app.items.kinds.meals import reading, suggest
    from app.items.kinds.meals.text import ai_context, reminders, to_text

    fid = await macros(db, user, 280)
    _row, doc, _ = await service.load(db, user, fid)
    all_of_it = doc.data
    ctx = service.make_context(db, user, fid, SPEC)
    async with last_months(user, fid) as (_s, got):
        recent = got.data
    for fn in (to_text, lambda d: ai_context(d, ctx), lambda d: reminders(d, ctx), lambda d: reading.read("my usual breakfast and soup 3", hydrate(d), ctx, {}), lambda d: suggest.build(hydrate(d), ctx.now, ctx.today)):
        assert await parts.ask(db, recent, fn) == fn(all_of_it)
    # Somebody back after a long time: what is counted in days reaches further.
    short = {**all_of_it, "days": {d: v for d, v in all_of_it["days"].items() if d < ago(150)}}
    closed = {}
    for d in short["days"]:
        closed.setdefault(d[:7], []).append(d)
    back = {**short, "days": parts.Days({}, {m: (doc_id, len(closed[m])) for m, doc_id in (await rows(fid)).items() if m in closed and m < ago(150)[:7]})}
    assert await parts.ask(db, back, to_text) == to_text({**short, "days": {d: v for d, v in short["days"].items() if d[:7] < ago(150)[:7]}})

# --------------------------------------------------------------- over the web

async def test_a_page_gets_the_last_months_and_the_rest_when_it_asks(client, db, user):  # noqa: F811
    fid = await macros(db, user, 280)
    full = (await client.get(f"/api/items/{fid}", headers=H(user))).json()
    assert "older" not in full and len(full["data"]["days"]) == 280  # a page from before
    assert (await client.post("/api/items/open/meals", headers=H(user))).json() == {"file_id": str(fid), "created": False}
    assert (await client.post("/api/items", headers=H(user), json={"kind": "meals"})).json()["data"] == full["data"]
    page = (await client.get(f"/api/items/{fid}?recent=1", headers=H(user))).json()
    assert page["older"] and len(page["data"]["days"]) < 125 and page["size_bytes"] == full["size_bytes"]
    first = min(page["older"])
    got = (await client.get(f"/api/items/{fid}/older?months={first}", headers=H(user))).json()["months"]
    assert list(got) == [first] and got[first]["id"] == page["older"][first][0] and len(got[first]["days"]) == page["older"][first][1]
    everything = (await client.get(f"/api/items/{fid}/older", headers=H(user))).json()["months"]
    assert {**{d: v for m in everything.values() for d, v in m["days"].items()}, **page["data"]["days"]} == full["data"]["days"]
    # A change in an old month: that month is another row, the others the same.
    d = min(got[first]["days"])
    r = await client.put(f"/api/items/{fid}?recent=1", headers=H(user), json={"base_revision": page["revision"], "patch": [{"op": "replace", "path": f"/days/{d}/water_ml", "value": 1}]})
    assert r.status_code == 200 and r.json()["fix"] == [], r.text
    assert {m for m in page["older"] if page["older"][m] != r.json()["older"][m]} == {first}
    full["data"]["days"][d]["water_ml"] = 1
    assert await whole(user, fid) == full["data"]
    # From an older state: the newest one comes back, without the old months.
    r = await client.put(f"/api/items/{fid}?recent=1", headers=H(user), json={"base_revision": page["revision"], "patch": [{"op": "remove", "path": f"/days/{d}"}]})
    assert r.status_code == 409 and r.json()["older"] and len(r.json()["data"]["days"]) < 125
    # The whole file at once still works, and so does saying the days anew.
    full["data"]["days"].pop(d)
    r = await client.put(f"/api/items/{fid}", headers=H(user), json={"base_revision": page["revision"] + 1, "data": full["data"]})
    assert r.status_code == 200 and r.json()["data"] == full["data"] == await whole(user, fid)
    r = await client.put(f"/api/items/{fid}?recent=1", headers=H(user), json={"base_revision": page["revision"] + 2, "patch": [{"op": "replace", "path": "/days", "value": {ago(1): {"water_ml": 5}}}]})
    assert r.status_code == 200 and {d: v["water_ml"] for d, v in (await whole(user, fid))["days"].items()} == {ago(1): 5} and await rows(fid) == {}

async def test_what_is_counted_over_all_the_years(client, db, user):  # noqa: F811
    fid = await macros(db, user, 280)
    page = (await client.get(f"/api/items/{fid}?recent=1", headers=H(user))).json()
    got = (await client.get(f"/api/items/k/meals/older/{fid}", headers=H(user))).json()
    n = sum(v[1] for v in page["older"].values())
    assert got["foods"] == {} and got["slots"] == {"breakfast": 2 * n, "dinner": n} and len(got["days"]) == n
    assert got["days"][0][:7] == max(page["older"]) and got["days"] == sorted(got["days"], reverse=True)


async def test_a_save_that_landed_without_an_answer_isnt_done_twice(client, db, user):  # noqa: F811
    fid = await macros(db, user, 150)
    page = (await client.get(f"/api/items/{fid}?recent=1", headers=H(user))).json()
    d = ago(1)
    body = {"save_id": "s1", "base_revision": page["revision"], "patch": [{"op": "replace", "path": f"/days/{d}/water_ml", "value": 900}]}
    first = (await client.put(f"/api/items/{fid}?recent=1", headers=H(user), json=body)).json()
    assert "had" not in first
    r = await client.put(f"/api/items/{fid}?recent=1", headers=H(user), json=body)
    assert r.status_code == 200 and r.json()["had"] and r.json()["revision"] == first["revision"] and r.json()["data"]["days"][d]["water_ml"] == 900
    # Another save against the old state still meets the newer one.
    assert (await client.put(f"/api/items/{fid}?recent=1", headers=H(user), json={**body, "save_id": "s2"})).status_code == 409


async def test_versions_and_undo_hold_the_old_months_too(client, db, user):  # noqa: F811
    fid = await macros(db, user, 280)
    before, was = await whole(user, fid), await rows(fid)
    old = ago(200)
    said = (await client.post(f"/api/items/k/meals/do/{fid}?recent=1", headers=H(user), json={"text": "my usual breakfast"})).json()
    assert said["undo"] and said["older"], said
    assert await rows(fid) == was  # a new line copies no old month
    # Something in an old month, then the line is taken back: that stays.
    r = await client.post(f"/api/items/{fid}/actions/set_day?recent=1", headers=H(user), json={"args": {"date": old, "note": "Rain"}})
    assert r.status_code == 200 and (await whole(user, fid))["days"][old]["note"] == "Rain"
    r = await client.post(f"/api/items/{fid}/undo/{said['undo']['version']}?recent=1", headers=H(user))
    assert r.status_code == 200, r.text
    now = await whole(user, fid)
    before["days"][old]["note"] = "Rain"
    assert now["days"].keys() == before["days"].keys() and [d for d in now["days"] if now["days"][d] != before["days"][d]] == []
    assert now == before
    # The version holds the month as it was, though the file has another.
    versions = (await db.execute(select(FileVersion).where(FileVersion.file_id == fid).order_by(FileVersion.created_at))).scalars().all()
    mine = next(v for v in versions if str(v.id) == said["undo"]["version"])
    before["days"][old]["note"] = ""
    assert len(mine.data["days"]) < 125 and {k: v[0] for k, v in mine.parts.items()} == was
    assert (await parts.whole_version(db, mine, "meals")) == before
    diff = (await client.get(f"/api/files/{fid}/versions/{mine.id}/diff", headers=H(user))).json()
    assert diff["kind"] == "item"
    # Restored: everything as then, by either way in.
    late = next(v for v in versions if v.created_at > mine.created_at)
    for url in (f"/api/items/{fid}/restore/{mine.id}?recent=1", f"/api/files/{fid}/versions/{late.id}/restore", f"/api/items/{fid}/restore/{mine.id}"):
        want = await parts.whole_version(db, mine if str(mine.id) in url else late, "meals")
        assert (await client.post(url, headers=H(user))).status_code == 200, url
        assert await whole(user, fid) == want, url

async def test_a_version_from_before_there_were_months(client, db, user):  # noqa: F811
    fid = await macros(db, user, 280)
    full = await whole(user, fid)
    del full["days"][ago(250)]
    v = FileVersion(file_id=fid, kind="item", data=full, source="auto", label="Old", size_bytes=0)
    db.add(v)
    await db.commit()
    r = await client.post(f"/api/items/{fid}/restore/{v.id}?recent=1", headers=H(user))
    assert r.status_code == 200 and await whole(user, fid) == full

async def test_a_month_no_version_needs_goes(db, user):
    fid = await macros(db, user, 280)

    async def count() -> int:
        return (await db.execute(select(func.count()).select_from(ItemPart).where(ItemPart.file_id == fid))).scalar_one()

    n = await count()

    async def note(words: str) -> None:
        row, doc, _ = await service.load(db, user, fid, need="edit", lock=True, recent=True)
        data = service.copy_of(doc.data)
        await service.run_action(service.make_context(db, user, fid, SPEC), SPEC, data, "set_day", {"date": ago(200), "note": words})
        await service.save_data(db, user, row, doc, data, base_revision=None)
        await db.commit()

    await note("one")
    first = await count()
    await note("two")  # within ten minutes: no version in between, so no copy either
    assert first <= n + 1 and await count() == first
    await db.execute(text("DELETE FROM file_versions WHERE file_id = :f"), {"f": fid})
    await parts.sweep(db)
    assert await count() == n == len(await rows(fid))
    await db.commit()

async def test_a_part_never_replaces_the_whole(db, user):
    fid = await macros(db, user, 280)
    db.expunge_all()
    db.add(user)
    row, doc, _ = await service.load(db, user, fid, need="edit", lock=True, recent=True)
    with pytest.raises(RuntimeError):
        await service.save_data(db, user, row, doc, {**doc.data, "days": parts.opened(doc.data["days"])}, base_revision=None)
    await db.rollback()
    await db.refresh(user)
    assert len((await whole(user, fid))["days"]) == 280

# -------------------------------------------------------------- how much work

async def test_one_more_line_is_the_same_work_after_years(client, db, user, monkeypatch):  # noqa: F811
    """Counted, not timed: the entries looked at and the bytes sent to the
    database for a line, a glass of water, its undo and opening the page."""
    from app.database import engine
    from tests.test_maps_timeline import _other

    seen = {"entries": 0, "sent": 0, "older": 0}
    check = MealsData.model_validate.__func__
    monkeypatch.setattr(MealsData, "model_validate", classmethod(lambda cls, data, **k: (seen.__setitem__("entries", seen["entries"] + sum(len(d.get("entries") or []) for d in (data.get("days") or {}).values())), check(cls, data, **k))[1]))
    for name in ("open_months", "open_in"):
        real = getattr(parts, name)

        async def opening(db_, what, months=None, real=real):  # noqa: ANN001, ANN202
            closed = parts.shut_in(what if isinstance(what, dict) else parts.view(what))
            seen["older"] += len(closed & set(closed if months is None else months))
            return await real(db_, what, months)

        monkeypatch.setattr(parts, name, opening)

    def sending(_c, _cur, _sql, params, _ctx, _many) -> None:  # noqa: ANN001
        seen["sent"] += len(str(params))

    def reading(part, *_) -> None:  # noqa: ANN001
        seen["older"] += "data" in part.__dict__

    event.listen(engine.sync_engine, "before_cursor_execute", sending)
    event.listen(ItemPart, "load", reading)
    event.listen(ItemPart, "refresh", reading)
    took = []
    try:
        for days in (150, 900):
            who = await _other(db)
            fid = await macros(db, who, days)
            seen.update(entries=0, sent=0, older=0)
            size = 0
            said = await client.post(f"/api/items/k/meals/do/{fid}?recent=1", headers=H(who), json={"text": "my usual breakfast"})
            for method, url in (("POST", f"/api/items/{fid}/undo/{said.json()['undo']['version']}?recent=1"), ("POST", "/api/items/open/meals"), ("GET", f"/api/items/{fid}?recent=1"), ("GET", f"/api/items/k/meals/today/{fid}")):
                r = await client.request(method, url, headers=H(who))
                assert r.status_code == 200, r.text
                size += len(r.content)
            r = await client.post(f"/api/items/{fid}/actions/log_water?recent=1", headers=H(who), json={"args": {"ml": 200}})
            assert r.status_code == 200
            took.append({**seen, "answer": size + len(said.content) + len(r.content)})
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", sending)
        event.remove(ItemPart, "load", reading)
        event.remove(ItemPart, "refresh", reading)
    short, long = took
    assert short["older"] == long["older"] == 0
    assert long["entries"] <= short["entries"] * 1.05
    # What grows is the list of which months there are.
    assert long["sent"] <= short["sent"] * 1.15 and long["answer"] <= short["answer"] * 1.15

# ------------------------------------------------------------------ the update

async def test_the_update_moves_the_months_and_back(db, user):
    from tests.test_home_upgrade import _alembic

    fid = await macros(db, user, 280)
    row, doc, _ = await service.load(db, user, fid, need="edit", lock=True, recent=True)
    data = service.copy_of(doc.data)
    data["days"][ago(1)]["water_ml"] = 7
    v = await service.save_data(db, user, row, doc, data, base_revision=None, keep_version=True, version_label="Kept")
    vid = v.id
    await db.commit()
    full, held = await whole(user, fid), await parts.whole_version(db, v, "meals")
    await db.commit()
    db.expunge_all()
    await _alembic("downgrade", "0610_clock_soft")
    # As the app before this one reads it: everything in the one row.
    assert (await db.execute(text("SELECT data FROM item_documents WHERE file_id = :f"), {"f": fid})).scalar_one() == full
    assert (await db.execute(text("SELECT data FROM file_versions WHERE id = :v"), {"v": vid})).scalar_one() == held
    await db.commit()
    await _alembic("upgrade", "head")
    assert await whole(user, fid) == full and len(await rows(fid)) >= 6
    assert (await db.execute(text("SELECT count(*) FROM jsonb_object_keys((SELECT data -> 'days' FROM item_documents WHERE file_id = :f))"), {"f": fid})).scalar_one() < 125
    # Again does nothing.
    import importlib.util
    from pathlib import Path

    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    spec = importlib.util.spec_from_file_location("m0580", next((Path(__file__).parents[1] / "alembic" / "versions").glob("*0580_item_parts.py")))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    was = await rows(fid)

    def again(conn) -> None:  # noqa: ANN001
        with Operations.context(MigrationContext.configure(conn)):
            m.upgrade()

    await (await db.connection()).run_sync(again)
    await db.commit()
    assert await rows(fid) == was and await whole(user, fid) == full
