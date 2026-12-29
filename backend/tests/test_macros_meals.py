"""Macros: meals with a name, the diary's own day, and undo of one change
(app/items/kinds/meals)."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta

import pytest

from app.items import days as item_days
from app.items import service
from app.items.kinds.meals import SPEC
from app.items.registry import get_spec
from app.items.spec import ActionError, ItemContext
from tests.test_item_meals import NOW, TZ, _fresh, _run, client  # noqa: F401

TODAY = NOW.date().isoformat()


def ctx(now=NOW, said=None):
    return ItemContext(db=None, user=None, file_id=None, now=now, tz=TZ, day_ends_at=SPEC.day_ends_at, said=said)  # type: ignore[arg-type]


async def breakfast(data: dict) -> str:
    await _run(data, "log_foods", {"slot": "breakfast", "items": [
        {"food_id": "b:egg", "amount": 2}, {"name": "Toast", "kcal": 90, "why": "one thin slice"}, {"food_id": "b:butter", "amount": 1},
    ]})
    return (await _run(data, "save_meal", {"name": "Usual breakfast", "from_slot": "breakfast", "nicknames": ["brekkie"]})).result["meal_id"]


# ------------------------------------------------------------------- a meal


async def test_a_meal_is_made_from_the_day_from_foods_or_from_a_recipe():
    data = _fresh()
    mid = await breakfast(data)
    meal = data["meals"][0]
    assert meal["id"] == mid and [i["name"] for i in meal["items"]] == ["Egg, whole", "Toast", "Butter, salted"] and meal["slot"] == "breakfast"
    assert meal["items"][1]["why"] == "one thin slice" and "time" not in meal["items"][0] and "group" not in meal["items"][0]
    out = await _run(data, "save_meal", {"name": "Shake", "items": [{"food_id": "b:whey"}, {"food_id": "b:milk-2", "amount": 300, "unit": "ml"}]})
    assert out.summary.startswith("Saved the meal “Shake”: 2 foods, ")
    group = data["days"][TODAY]["entries"][0]["group"]
    await _run(data, "save_meal", {"name": "Same thing", "entry_ids": [group]})
    assert len(data["meals"][2]["items"]) == 3
    with pytest.raises(ActionError, match="already a meal called"):
        await _run(data, "save_meal", {"name": "usual  Breakfast", "items": [{"food_id": "b:egg"}]})
    with pytest.raises(ActionError, match="nothing to save"):
        await _run(data, "save_meal", {"name": "Dinner thing", "from_slot": "dinner"})


async def test_it_logs_whole_or_in_part_and_stays_one_line():
    data = _fresh()
    await breakfast(data)
    data["days"].clear()
    out = await _run(data, "log_saved_meal", {"meal": "my usual breakfast", "servings": 0.5})
    es = data["days"][TODAY]["entries"]
    assert out.summary == "Logged Usual breakfast (half) to Breakfast today: about 167 calories"
    assert len({e["group"] for e in es}) == 1 and {(e["meal_name"], e["meal_scale"]) for e in es} == {("Usual breakfast", 0.5)}
    assert [e["amount"] for e in es] == [1, 0.5, 0.5]
    whole = await _run(data, "change_logged", {"logged": out.result["group"], "servings": 1})
    assert [e["amount"] for e in es] == [2, 1, 1] and "Usual breakfast in Breakfast today: about" in whole.summary
    out = await _run(data, "change_logged", {"logged": es[1]["id"], "servings": 1.5})
    assert "(one and a half)" in out.summary and es[0]["amount"] == 3 and es[0]["meal_scale"] == 1.5
    for k in (0.5, 2, 0.5, 1.5, 1):  # back and forth loses nothing
        await _run(data, "change_logged", {"logged": es[0]["id"], "servings": k})
    assert es[0]["amount"] == 2 and es[0]["n"]["kcal"] == pytest.approx(143, abs=0.5) and es[0]["grams"] == pytest.approx(100, abs=0.2)
    out = await _run(data, "change_logged", {"logged": es[0]["group"], "move_to_date": "yesterday", "slot": "lunch"})
    assert data["days"][TODAY]["entries"] == [] and "in Lunch yesterday, on Fri 30 Oct" in out.summary
    moved = data["days"]["2026-10-30"]["entries"]
    assert len(moved) == 3 and all(e["time"] is None and e["slot"] == "lunch" for e in moved)
    out = await _run(data, "delete_entries", {"entry_ids": [moved[0]["group"]]})
    assert out.result["removed"] == 3 and data["days"]["2026-10-30"]["entries"] == []


async def test_changing_a_meal_leaves_the_days_alone():
    data = _fresh()
    await breakfast(data)
    before = [dict(e) for e in data["days"][TODAY]["entries"]]
    out = await _run(data, "edit_saved_meal", {"meal": "brekkie", "name": "Big breakfast", "amounts": {"egg": 3}, "remove": ["butter"], "add": [{"food_id": "b:banana"}], "slot": ""})
    m = data["meals"][0]
    assert [(i["name"], i["amount"]) for i in m["items"]] == [("Egg, whole", 3), ("Toast", 1), ("Banana", 1)] and m["slot"] is None and m["name"] == "Big breakfast"
    assert m["items"][0]["n"]["kcal"] == pytest.approx(214.5, abs=0.2) and "Days you already logged stay" in out.summary
    assert data["days"][TODAY]["entries"] == before
    with pytest.raises(ActionError, match="There's no 'bacon' in"):
        await _run(data, "edit_saved_meal", {"meal": m["id"], "remove": ["bacon"]})
    with pytest.raises(ActionError, match="at least one food"):
        await _run(data, "edit_saved_meal", {"meal": m["id"], "remove": ["egg", "toast", "banana"]})


async def test_an_assistant_is_told_which_meals_fit_a_vague_name():
    data = _fresh()
    for name in ("Green smoothie", "Berry smoothie"):
        await _run(data, "save_meal", {"name": name, "items": [{"food_id": "b:banana"}]})
    with pytest.raises(ActionError, match="More than one saved meal could be 'smoothie'.*Ask which one"):
        await _run(data, "log_saved_meal", {"meal": "smoothie"})
    with pytest.raises(ActionError, match="no saved meal 'curry'. Saved meals: “Green smoothie”, “Berry smoothie”"):
        await _run(data, "log_saved_meal", {"meal": "curry"})
    text = SPEC.ai_context(data, ctx())
    assert f"- {data['meals'][0]['id']}: Green smoothie" in text


async def test_foods_of_one_message_are_one_line_and_said_in_words():
    data = _fresh()
    out = await _run(data, "log_foods", {"items": [{"food_id": "b:egg", "amount": 2}, {"food_id": "b:bread-white"}, {"name": "Burger", "kcal": 520, "why": "usual size burger"}]})
    es = data["days"][TODAY]["entries"]
    assert len({e["group"] for e in es}) == 1 and es[2]["why"] == "usual size burger"
    assert out.summary.startswith("Logged Egg, white bread and burger to Breakfast today: about") or out.summary.startswith("Logged Egg, bread")
    await _run(data, "log_foods", {"items": [{"food_id": "b:apple"}]})
    assert es[3]["group"] is None


# ------------------------------------------------------------- the right day


async def test_a_snack_at_one_in_the_night_belongs_to_the_evening_before():
    late = ctx(datetime(2026, 11, 1, 1, 20, tzinfo=TZ))
    data = _fresh()
    out = await _run(data, "log_foods", {"items": [{"food_id": "b:apple"}]}, late)
    assert list(data["days"]) == [TODAY] and "today, still Sat 31 Oct" in out.summary
    # A model that gives the calendar's date for "now" lands on the same evening…
    late.said = "I just had an apple"
    await _run(data, "log_foods", {"date": "2026-11-01", "items": [{"food_id": "b:apple"}]}, late)
    assert list(data["days"]) == [TODAY] and len(data["days"][TODAY]["entries"]) == 2
    # …unless tomorrow is what they said.
    late.said = "I'll have an apple tomorrow, put it in"
    await _run(data, "log_foods", {"date": "2026-11-01", "items": [{"food_id": "b:apple"}]}, late)
    assert set(data["days"]) == {TODAY, "2026-11-01"}
    late.said = "I had an apple"
    with pytest.raises(item_days.AnotherDay, match="today is Saturday 2026-10-31"):
        await _run(data, "log_foods", {"date": "2026-10-30", "items": [{"food_id": "b:apple"}]}, late)


@pytest.mark.parametrize(
    ("said", "action", "args", "ok"),
    [
        # They name no day: today, whatever the model says.
        ("two eggs and toast", "log_foods", {"date": "2026-10-30"}, False),
        ("two eggs and toast", "log_foods", {"date": "yesterday"}, False),
        ("two eggs and toast", "log_foods", {"date": "2025-10-31"}, False),
        ("two eggs and toast", "log_foods", {"date": "2026-10-31"}, True),
        ("same breakfast as yesterday", "log_foods", {"date": "2026-10-30"}, False),
        ("same as yesterday", "copy_day", {"from_date": "yesterday", "to_date": "yesterday"}, False),
        ("same as yesterday", "copy_day", {"from_date": "yesterday"}, True),
        ("same dinner as Thursday", "copy_day", {"from_date": "2026-10-29", "to_date": "2026-10-31"}, True),
        ("yesterday's leftovers for lunch", "log_foods", {"date": "yesterday"}, False),
        ("log my usual breakfast", "log_saved_meal", {"date": "2026-10-30"}, False),
        ("actually only one egg", "edit_entry", {"move_to_date": "2026-10-30"}, False),
        ("that was the wrong meal, it was lunch", "change_logged", {"move_to_date": "yesterday"}, False),
        # They name one: that day, and not a third.
        ("I forgot to log dinner yesterday: steak", "log_foods", {"date": "2026-10-30"}, True),
        ("I forgot to log dinner yesterday: steak", "log_foods", {"date": "2026-10-29"}, False),
        ("move it to yesterday", "change_logged", {"move_to_date": "yesterday"}, True),
        ("move it to yesterday", "edit_entry", {"move_to_date": "2026-10-28"}, False),
        ("I had pizza on Wednesday", "log_foods", {"date": "2026-10-28"}, True),
        ("I had pizza on Wednesday", "log_foods", {"date": "2026-10-29"}, False),
        ("pizza on the 28th", "log_foods", {"date": "2026-10-28"}, True),
        ("2 days ago I had pizza", "log_foods", {"date": "2026-10-28"}, False),
        ("pizza over the weekend", "log_foods", {"date": "2026-10-25"}, True),  # vague: the model may choose, and says which
    ],
)
def test_a_model_with_the_wrong_date_is_refused(said, action, args, ok):
    if ok:
        item_days.check(ctx(said=said), "meals", action, args, {})
    else:
        with pytest.raises(item_days.AnotherDay):
            item_days.check(ctx(said=said), "meals", action, args, {})


def test_reminders_after_midnight_belong_to_the_evening_before():
    data = SPEC.validate({"settings": {"reminders": True, "close_day_at": "01:00", "meal_slots": [{"id": "dinner", "name": "Dinner", "remind_at": "19:00"}]}})
    due = {r.key: r.due_at for r in SPEC.reminders(data, ctx())}
    assert due[f"meal:{TODAY}:dinner"] == datetime(2026, 10, 31, 19, 0, tzinfo=TZ) and due[f"close:{TODAY}"] == datetime(2026, 11, 1, 1, 0, tzinfo=TZ)


# --------------------------------------------------------------- for a person


async def _mine(db, user, **data):
    row, _made = await service.open_app(db, user, "meals")
    doc = (await service.load(db, user, row.id))[1]
    await service.save_data(db, user, row, doc, {**doc.data, **data}, base_revision=None)
    await db.commit()
    return row, doc


def _meal(mid: str, name: str, slot: str | None = None) -> dict:
    return {"id": mid, "name": name, "slot": slot, "items": [{"name": "Oats", "n": {"kcal": 200, "protein": 8}}, {"name": "Milk", "n": {"kcal": 100, "protein": 6}}]}


async def test_words_log_at_once_name_the_day_and_undo_only_themselves(db, user):
    from app.chat.undo import take_back
    from app.items.kinds.meals import quick

    row, doc = await _mine(db, user, meals=[_meal("m1", "Usual breakfast", "breakfast"), _meal("m2", "Green smoothie"), _meal("m3", "Berry smoothie")])
    today = service.make_context(db, user, row.id, get_spec("meals")).today
    said = await quick.do(db, user, "log my usual breakfast")
    assert said and said.ok and said.says.startswith("Logged Usual breakfast to Breakfast today") and said.says.endswith("300 calories.") and said.undo
    await quick.do(db, user, "log half my green smoothie for yesterday")
    await db.refresh(doc)
    assert {d: len(x["entries"]) for d, x in doc.data["days"].items()} == {today.isoformat(): 2, (today - timedelta(days=1)).isoformat(): 2}
    # Taking the first back leaves what came after.
    await take_back(db, user, said.undo)
    await db.refresh(doc)
    assert {d: len(x["entries"]) for d, x in doc.data["days"].items() if x["entries"]} == {(today - timedelta(days=1)).isoformat(): 2}

    which = await quick.do(db, user, "my smoothie")
    assert which.says == "Which one: Green smoothie or Berry smoothie?" and which.undo is None
    picked = await quick.do(db, user, "the berry one", pending=which.pending())
    assert picked.ok and "Berry smoothie" in picked.says
    assert await quick.do(db, user, "what did I eat today?") is None and await quick.do(db, user, "neither", pending=which.pending()) is None


async def test_nobody_elses_diary_is_touched(db, user):
    from app.items.kinds.meals import quick

    assert await quick.do(db, user, "log my usual breakfast") is None  # no Macros yet: nothing is made
    assert await service.primary_file(db, user, "meals") is None
    assert await quick.do(db, user, "log my usual breakfast", file_id=uuid.uuid4()) is None


async def test_an_old_diary_takes_the_new_name_unless_it_has_its_own(db, user):
    from app.files.models import FileFolder

    row, doc = await _mine(db, user, days={"2021-03-04": {"entries": [{"id": "e1", "name": "Toast", "slot": "breakfast", "n": {"kcal": 90}}]}})
    folder = await db.get(FileFolder, row.folder_id)
    row.filename = row.original_filename = "Meals & Macros.meals"
    folder.name = "Meals & Macros"
    await db.commit()
    again, made = await service.open_app(db, user, "meals")
    assert not made and again.id == row.id and again.filename == "Macros.meals" and folder.name == "Macros"
    assert (await service.load(db, user, row.id))[1].data["days"]["2021-03-04"]["entries"][0]["name"] == "Toast"
    row.filename = "Our kitchen diary.meals"
    await db.commit()
    assert (await service.open_app(db, user, "meals"))[0].filename == "Our kitchen diary.meals"
