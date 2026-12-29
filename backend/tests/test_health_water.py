"""Water goes from Health to Macros once: the larger of the two, never the
sum, and nothing is lost."""
from __future__ import annotations

import copy
import importlib.util
from pathlib import Path

import pytest

from app.items import service
from app.items.kinds.health import SPEC as HEALTH
from app.items.kinds.health.water import move
from app.items.kinds.meals import SPEC as MACROS
from app.items.models import ItemDocument
from tests.test_habits_circles import get, put
from tests.test_notes_core import H, client, mk_user  # noqa: F401 (fixtures)

_spec = importlib.util.spec_from_file_location("m0591", next((Path(__file__).parents[1] / "alembic" / "versions").glob("*_0591_*.py")))
M = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(M)


def glass(i: int, at: str, ml: float = 250, note: str = "") -> dict:
    return {"id": f"g{i}", "metric": "water", "at": at, "value": ml, "note": note}


def both(readings: list[dict], days: dict) -> tuple[dict, dict]:
    return HEALTH.validate({"readings": readings}), MACROS.validate({"days": days})


WEIGHT = {"id": "w", "metric": "weight", "at": "2026-12-01T07:00:00+10:00", "value": 75}


@pytest.mark.parametrize("fn", [move, M._move], ids=["the app's", "the migration's"])
@pytest.mark.parametrize(("glasses", "macros", "want"), [
    ([], {"2026-12-01": 500}, {"2026-12-01": 500}),
    ([("2026-12-01T09:00:00+10:00", 250), ("2026-12-01T12:00:00+10:00", 500)], {}, {"2026-12-01": 750}),
    # The same glasses in both apps, or some of them: the larger, never 1,250.
    ([("2026-12-01T09:00:00+10:00", 250), ("2026-12-01T12:00:00+10:00", 250)], {"2026-12-01": 750}, {"2026-12-01": 750}),
    ([("2026-12-01T09:00:00+10:00", 1000)], {"2026-12-01": 250, "2026-12-02": 250}, {"2026-12-01": 1000, "2026-12-02": 250}),
    # The day it was where they were, not in UTC.
    ([("2026-12-01T00:30:00+10:00", 250), ("2026-12-01T23:30:00-05:00", 250)], {}, {"2026-12-01": 500}),
    ([("2026-12-01T09:00:00+10:00", 15000), ("2026-12-01T10:00:00+10:00", 15000)], {}, {"2026-12-01": 20000}),
])
def test_a_day_at_a_time(fn, glasses, macros, want):
    h, m = both([WEIGHT, *[glass(i, at, ml) for i, (at, ml) in enumerate(glasses)]], {d: {"water_ml": ml} for d, ml in macros.items()})
    assert fn(h, m) == len(glasses)
    assert {d: x["water_ml"] for d, x in m["days"].items()} == want
    assert [r["id"] for r in h["readings"]] == ["w"]
    assert MACROS.validate(copy.deepcopy(m)) == m and HEALTH.validate(copy.deepcopy(h)) == h
    was = copy.deepcopy((h, m))
    assert fn(h, m) == 0 and (h, m) == was  # a second time does nothing


@pytest.mark.parametrize("fn", [move, M._move])
def test_food_and_notes_stay(fn):
    h, m = both([glass(1, "2026-12-01T09:00:00+10:00", note="With lemon"), glass(2, "2026-12-01T10:00:00+10:00", note="With lemon")],
                {"2026-12-01": {"entries": [{"id": "e", "name": "Soup", "meal": "lunch", "n": {"kcal": 200}}], "note": "Cold day", "complete": True}})
    food = copy.deepcopy(m["days"]["2026-12-01"]["entries"])
    fn(h, m)
    d = m["days"]["2026-12-01"]
    assert d["entries"] == food and d["complete"] and d["note"] == "Cold day\nWith lemon" and d["water_ml"] == 500


@pytest.mark.parametrize("fn", [move, M._move])
def test_a_full_macros_leaves_the_rest_in_health(fn, monkeypatch):
    monkeypatch.setattr("app.items.kinds.health.water.MOST_DAYS", 2)
    monkeypatch.setattr(M, "MOST_DAYS", 2)
    h, m = both([glass(i, f"2026-12-0{i}T09:00:00+10:00") for i in range(1, 5)], {"2026-12-01": {"water_ml": 100}})
    assert fn(h, m) == 2
    assert sorted(m["days"]) == ["2026-12-01", "2026-12-04"] and [r["id"] for r in h["readings"]] == ["g2", "g3"]


def _again(db) -> None:
    for doc in [o for o in db if isinstance(o, ItemDocument)]:
        db.expire(doc)


async def test_the_migration_twice_and_for_the_right_people(db, client):  # noqa: F811
    ann, bob, cat = [await mk_user(db, n) for n in ("ann", "bob", "cat")]
    water = {"readings": [WEIGHT, glass(1, "2026-12-01T09:00:00+10:00"), glass(2, "2026-12-01T10:00:00+10:00")]}
    await put(db, ann, "meals", {"days": {"2026-12-01": {"water_ml": 300}}})  # first, or it would go along already
    await put(db, ann, "health", copy.deepcopy(water))
    await put(db, bob, "health", copy.deepcopy(water))  # no Macros
    await put(db, cat, "meals", {"days": {"2026-12-01": {"water_ml": 300}}})  # no Health
    await db.commit()
    before = (await service.primary_file(db, ann, "health"))[1].revision
    assert await (await db.connection()).run_sync(M.run) == 1
    await db.commit()
    _again(db)
    assert (await service.primary_file(db, ann, "health"))[1].revision == before + 1  # open pages fetch it again
    assert [r["metric"] for r in (await get(db, ann, "health"))["readings"]] == ["weight"]
    assert (await get(db, ann, "meals"))["days"]["2026-12-01"]["water_ml"] == 500
    assert len((await get(db, bob, "health"))["readings"]) == 3
    assert (await get(db, cat, "meals"))["days"]["2026-12-01"]["water_ml"] == 300
    assert await (await db.connection()).run_sync(M.run) == 0

    # Bob gets Macros later: his water goes along.
    await service.open_app(db, bob, "meals")
    await db.commit()
    _again(db)
    assert (await get(db, bob, "meals"))["days"]["2026-12-01"]["water_ml"] == 500
    assert [r["metric"] for r in (await get(db, bob, "health"))["readings"]] == ["weight"]


async def test_after_midnight_the_water_is_still_the_evenings(db, client, monkeypatch):  # noqa: F811
    from datetime import datetime

    class OneAtNight(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 12, 2, 1, 0, tzinfo=tz)

    ann = await mk_user(db, "ann")
    await put(db, ann, "meals", {"days": {"2026-12-01": {"water_ml": 1500}}})
    monkeypatch.setattr(service, "datetime", OneAtNight)
    assert (await client.get("/api/items/k/health/around", headers=H(ann))).json()["water"]["ml"] == 1500
