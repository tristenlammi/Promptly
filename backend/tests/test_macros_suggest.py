"""What Macros pencils into today, and when it keeps quiet
(app/items/kinds/meals/suggest.py)."""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta

import pytest

from app.items.kinds.meals import SPEC, quick, suggest
from app.items.kinds.meals.models import hydrate
from app.items.spec import ActionError, ItemContext
from tests.test_item_meals import TZ, _run

NOON = datetime(2026, 12, 29, 12, 10, tzinfo=TZ)  # a Tuesday
TODAY = date(2026, 12, 29)
FILE = uuid.UUID("11111111-2222-3333-4444-555555555555")


def e(name: str, slot: str, time: str | None = None, kcal: float = 400, **kw) -> dict:
    return {"id": f"e{uuid.uuid4().hex[:8]}", "name": name, "slot": slot, "time": time, "n": {"kcal": kcal, "protein": 20}, **kw}


def bowl(time="12:20", group=None) -> list[dict]:
    g = group or f"g{uuid.uuid4().hex[:8]}"
    return [e(n, "lunch", time, 250, group=g, meal_id="m1", meal_name="Chicken bowl") for n in ("Chicken", "Rice")]


def diary(days: dict[int, list[dict]], **more) -> dict:
    """{days ago: entries}."""
    d = {(TODAY - timedelta(days=n)).isoformat(): {"entries": es} for n, es in days.items()}
    meals = [{"id": "m1", "name": "Chicken bowl", "slot": "lunch", "items": [{"name": "Chicken", "n": {"kcal": 250}}, {"name": "Rice", "n": {"kcal": 250}}]}]
    return hydrate(SPEC.validate({"days": d, "meals": meals, **more}))


def ctx(now=NOON, plan=None, workout=None) -> ItemContext:
    async def read(kind):
        got = {"mealplan": plan, "workout": workout}.get(kind)
        return (FILE, kind, got) if got else None

    return ItemContext(db=None, user=None, file_id=None, now=now, tz=TZ, read_item=read, day_ends_at=3)  # type: ignore[arg-type]


def offered(data, now=NOON, **kw) -> list[tuple[str, str]]:
    c = ctx(now)
    return [(s["name"], s["why"]) for s in suggest.build(data, c.now, c.today, **kw)]


LUNCHES = {1: bowl(), 4: bowl(), 5: bowl("12:40"), 6: [e("Sandwich", "lunch", "12:10")], 7: bowl(), 8: bowl()}


def test_the_usual_lunch_waits_at_lunch():
    data = diary(LUNCHES)
    assert offered(data) == [("Chicken bowl", "Your usual lunch")]
    s = suggest.build(data, NOON, TODAY)[0]
    assert s["meal"] == "m1" and s["n"]["kcal"] == 500 and s["time"] == "12:20"
    assert offered(data, NOON.replace(hour=8)) == [("Chicken bowl", "Your usual lunch")]  # later today, below "now"
    assert offered(data, NOON.replace(hour=16)) == []  # that time has gone by
    data["days"][TODAY.isoformat()] = {"entries": [e("Soup", "lunch")], "water_ml": 0, "note": "", "complete": False}
    assert offered(data) == []  # lunch is there already


@pytest.mark.parametrize(
    "days",
    [
        {},
        {1: bowl(), 4: bowl()},  # twice is no habit
        {1: bowl(), 2: [e("Soup", "lunch")], 4: bowl(), 5: [e("Pasta", "lunch")], 6: [e("Salad", "lunch")], 7: bowl(), 8: [e("Curry", "lunch")], 11: [e("Wrap", "lunch")]},  # now this, now that
        {15: bowl(), 18: bowl(), 19: bowl(), 20: bowl()},  # not lately
    ],
)
def test_it_keeps_quiet_when_it_isnt_sure(days):
    assert offered(diary(days)) == []


def test_weekend_and_weekday_are_two_habits():
    pancakes = lambda: [e("Pancakes", "breakfast", "09:30")]  # noqa: E731
    oats = lambda: [e("Oats", "breakfast", "07:30")]  # noqa: E731
    data = diary({2: pancakes(), 3: pancakes(), 9: pancakes(), 10: pancakes(), 1: oats(), 4: oats(), 5: oats(), 6: oats(), 7: oats()})
    assert offered(data, NOON.replace(hour=7)) == [("Oats", "Your usual breakfast")]
    assert suggest.habit(data, "breakfast", date(2027, 1, 2))[0]["name"] == "Pancakes"


async def test_one_tap_logs_it_and_one_waves_it_away():
    data = diary(LUNCHES)
    key = suggest.build(data, NOON, TODAY)[0]["key"]
    out = await _run(data, "log_suggestion", {"key": key}, ctx())
    today = data["days"][TODAY.isoformat()]["entries"]
    assert out.summary == "Logged Chicken bowl to Lunch today: 500 calories" and len(today) == 2 and {x["meal_name"] for x in today} == {"Chicken bowl"}
    with pytest.raises(ActionError, match="isn't there any more"):
        await _run(data, "log_suggestion", {"key": key}, ctx())  # a second tap changes nothing

    data = diary(LUNCHES)
    await _run(data, "wave_away", {"key": key}, ctx())
    assert offered(data) == [] and data["days"][TODAY.isoformat()]["entries"] == []
    await _run(data, "wave_away", {"key": key, "back": True}, ctx())
    assert offered(data) == [("Chicken bowl", "Your usual lunch")]


def test_waved_away_three_times_it_stops_asking_until_its_eaten_again():
    data = diary({n + 4: es for n, es in LUNCHES.items()})
    key = "habit:lunch:m:m1"
    for n in (1, 2, 3):
        data["days"][(TODAY - timedelta(days=n)).isoformat()] = {"entries": [], "waved": [key], "water_ml": 0, "note": "", "complete": False}
    assert offered(data) == []
    data["days"][(TODAY - timedelta(days=1)).isoformat()]["entries"] = bowl()
    assert offered(data) == [("Chicken bowl", "Your usual lunch")]


PLAN = {
    "recipes": [{"id": "curry", "title": "Chickpea curry", "servings": 4, "nutrition": {"calories": 540, "protein_g": 22}}, {"id": "secret", "title": "No numbers", "nutrition": {}}],
    "plan": [
        {"id": "p1", "date": "2026-12-29", "slot": "dinner", "recipe_id": "curry"},
        {"id": "p2", "date": "2026-12-29", "slot": "lunch", "recipe_id": "secret"},
        {"id": "p3", "date": "2026-12-30", "slot": "dinner", "recipe_id": "curry"},
    ],
}


async def test_tonights_dinner_comes_from_recipes():
    data = diary({1: [e("Steak", "dinner", "19:00")], 4: [e("Steak", "dinner", "19:00")], 5: [e("Steak", "dinner", "19:00")]})
    assert offered(data, plan=(FILE, "Recipes", PLAN)) == [("Chickpea curry", "Planned for tonight in Recipes")]  # what's planned beats the habit
    out = await _run(data, "log_suggestion", {"key": "recipe:p1", "servings": 0.5}, ctx(plan=PLAN))
    [x] = data["days"][TODAY.isoformat()]["entries"]
    assert out.summary == "Logged Chickpea curry (half) to Dinner today: 270 calories" and x["food_ref"].endswith(":curry") and x["amount"] == 0.5 and x["source"] == "mealplan"
    assert offered(data, plan=(FILE, "Recipes", PLAN)) == []


def _training(*ago: int, today: dict | None = None, planned: str | None = None) -> dict:
    ws = [{"id": f"w{n}", "date": (TODAY - timedelta(days=n)).isoformat(), "started_at": None} for n in ago]
    from app.items.kinds.workout.models import WorkoutData

    data = {"workouts": ws + ([today] if today else []), "planned": [{"id": "s", "date": TODAY.isoformat(), "time": planned, "status": "planned"}] if planned else []}
    return WorkoutData.model_validate(data).model_dump(mode="json")  # as Workout itself keeps it


def test_a_shake_after_training_and_only_then():
    shake = lambda: e("Protein shake", "snacks", "18:15", 220)  # noqa: E731
    data = diary({1: [e("Soup", "lunch")], 2: [shake()], 4: [shake(), e("Soup", "lunch")], 6: [e("Dal", "lunch")], 7: [shake()], 8: [e("Pie", "lunch")]})
    evening = NOON.replace(hour=18)
    done = {"id": "w0", "date": TODAY.isoformat(), "started_at": "2026-12-29T06:00:00Z", "ended_at": "2026-12-29T07:00:00Z"}  # 17:00 to 18:00 here
    assert offered(data, evening, workout=(FILE, "Workout", _training(2, 4, 7, today=done))) == [("Protein shake", "After your workout at 17:00")]
    assert offered(data, NOON, workout=(FILE, "Workout", _training(2, 4, 7, planned="17:00"))) == [("Protein shake", "After your workout at 17:00")]
    assert offered(data, evening, workout=(FILE, "Workout", _training(2, 4, 7))) == []  # no training today
    assert offered(data, evening, workout=(FILE, "Workout", _training(1, 6, 8, today=done))) == [("Protein shake", "Your usual snack")]  # had, but never after training


def test_they_can_be_turned_off():
    assert offered(diary(LUNCHES, settings={"suggestions": False})) == []


async def test_my_usual_lunch_works_without_a_saved_meal():
    toast = lambda: [e("Toast", "breakfast", "07:30", 90), e("Coffee", "breakfast", "07:30", 5)]  # noqa: E731
    data = diary({1: toast(), 4: toast(), 5: toast(), 6: toast()})
    got = quick.read("log my usual breakfast", data, ctx(NOON.replace(hour=8)))
    assert [(a.action, a.args) for a in got.acts] == [("log_usual", {"slot": "breakfast"})]
    out = await _run(data, "log_usual", {"slot": "breakfast"}, ctx(NOON.replace(hour=8)))
    assert out.summary == "Logged Toast and coffee to Breakfast today: 95 calories"
    assert quick.read("log my usual dinner", data, ctx()) is None  # nothing plain: a model may ask
