"""Workout on a real day (``items/kinds/workout``): a taken machine, half an
hour, another place, a sore shoulder, a run nobody planned, and what each of
those looks like on Today, in the calendar and in chat."""
from __future__ import annotations

import copy
import json
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest

from app.items import service
from app.items.kinds.workout import SPEC, fit, to_text
from app.items.kinds.workout import science as sci
from app.items.kinds.workout.catalog import builtin
from app.items.kinds.workout.changes import as_text, lines
from app.items.kinds.workout.models import WorkoutData, expand, go_to_place
from tests.test_home import client  # noqa: F401
from tests.test_item_workout import NOW, _ctx, _fresh, _history, _refused, run
from tests.test_notes_core import mk_user

TODAY = "2026-11-02"
CASES = Path(__file__).parent / "workout_fit_cases.json"

UPPER = [
    {"exercise": "bench", "sets": 4, "reps_min": 6, "reps_max": 8},
    {"exercise": "barbell row", "sets": 4, "reps_min": 8, "reps_max": 10},
    {"exercise": "overhead press", "sets": 3, "reps_min": 8, "reps_max": 10},
    {"exercise": "lat pulldown", "sets": 3, "reps_min": 10, "reps_max": 12},
    {"exercise": "lateral raise", "sets": 3, "reps_min": 12, "reps_max": 15},
    {"exercise": "cable curl", "sets": 3, "reps_min": 10, "reps_max": 15},
]
LOWER = [{"exercise": "back squat", "sets": 4, "reps_min": 5, "reps_max": 6}, {"exercise": "leg curl", "sets": 3}]


def _week(**settings) -> dict:
    d = _fresh(**settings)
    run(d, "plan_week", {"sessions": [
        {"date": TODAY, "name": "Upper body", "exercises": UPPER},
        {"date": "2026-11-04", "name": "Legs", "exercises": LOWER},
        {"date": "2026-11-07", "name": "Upper body", "exercises": UPPER[:3]},
    ]})
    return d


# ------------------------------------------------------------------- the words


def test_every_exercise_has_two_short_tips():
    for e in builtin().values():
        assert len(e["tips"]) == 2 and all(0 < len(t) <= 80 for t in e["tips"]), e["id"]


# --------------------------------------------------------------------- places


def test_old_files_get_one_place_and_keep_their_equipment():
    old = WorkoutData.model_validate({"settings": {"equipment": ["dumbbell", "bench"], "bar_kg": 15}}).model_dump()
    (p,) = old["settings"]["places"]
    assert p["name"] == "Home" and p["equipment"] == ["dumbbell", "bench"] and p["bar_kg"] == 15
    assert _fresh()["settings"]["places"][0]["name"] == "Gym"


def test_each_place_remembers_what_is_there():
    d = _fresh()
    run(d, "set_profile", {"place": "home", "equipment": ["dumbbell", "bench"], "dumbbell_max": 24})
    st = d["settings"]
    assert [p["name"] for p in st["places"]] == ["Gym", "Home"] and st["dumbbell_max_kg"] == 24
    run(d, "set_profile", {"place": "Gym"})
    assert st["equipment"] is not None and d["settings"]["equipment"] == ["full_gym"] and d["settings"]["dumbbell_max_kg"] != 24
    # Changed in the one they're at: kept there when they come back.
    run(d, "set_profile", {"bar": 15})
    run(d, "set_profile", {"place": "home"})
    assert d["settings"]["equipment"] == ["dumbbell", "bench"]
    run(d, "set_profile", {"place": "gym"})
    assert d["settings"]["bar_kg"] == 15
    _refused(d, "set_profile", {"place": "beach"}, "no place called")
    assert not go_to_place(d["settings"], "nowhere")
    assert "trains at: Gym" in to_text(d)


# ------------------------------------------------------------- "is it taken?"


def test_the_swap_list_trains_the_same_with_what_is_there():
    d = _history(_fresh())
    names = [e["id"] for e in fit.swaps(d, "bench_press")]
    ex = builtin()
    assert names and all(ex[n]["primary"][0] == "chest" and ex[n]["pattern"] == "push_h" for n in names[:3])
    # One that isn't on the same bench comes first; one they know before one they don't.
    assert ex[names[0]]["equipment"] != ex["bench_press"]["equipment"]
    run(d, "log_workout", {"date": "2026-10-30", "exercises": [{"exercise": "machine chest press", "set_count": 3, "reps": 10, "load": 60}]})
    assert fit.swaps(d, "bench_press")[0]["id"] == "machine_chest_press"
    d["settings"].update(equipment=["dumbbell", "bench"])
    assert all(sci.is_available(e, d["settings"]) for e in fit.swaps(d, "bench_press"))
    d["settings"]["avoid_exercises"] = [fit.swaps(d, "bench_press")[0]["id"]]
    assert fit.swaps(d, "bench_press")[0]["id"] not in d["settings"]["avoid_exercises"]


def test_swapping_one_half_way_keeps_what_was_done():
    d = _history(_week())
    run(d, "start_session", {})
    run(d, "log_sets", {"exercise": "bench", "sets": [{"load": 80, "reps": 8}]})
    n = len(d["active"]["exercises"])
    run(d, "swap_exercise", {"from_exercise": "bench", "to_exercise": "machine chest press", "scope": "active"})
    a, b = d["active"]["exercises"][:2]
    assert len(d["active"]["exercises"]) == n + 1 and a["exercise_id"] == "bench_press"
    assert [s["reps"] for s in a["sets"]] == [8] and b["exercise_id"] != "bench_press"
    assert sum(1 for s in b["sets"] if s["type"] != "warmup") == 3 and a["id"] != b["id"]


def test_later_puts_it_last():
    d = _week()
    run(d, "start_session", {})
    run(d, "do_later", {"exercise": "bench"})
    assert d["active"]["exercises"][-1]["exercise_id"] == "bench_press"


# --------------------------------------------------------------- half an hour


def test_the_same_cases_as_the_web_app():
    """``fit.ts`` runs these too: they mustn't drift apart."""
    for c in json.loads(CASES.read_text("utf-8")):
        d = expand(SPEC.validate({"settings": c.get("settings") or {}, "workouts": c.get("workouts") or []}))
        if "swaps" in c:
            assert [e["id"] for e in fit.swaps(d, c["exercise"], not_these=set(c.get("not") or []))] == c["swaps"], c["name"]
            continue
        rxs = expand(SPEC.validate({"planned": [{"id": "s", "name": "S", "date": TODAY, "exercises": c["exercises"]}]}))["planned"][0]["exercises"]
        before = copy.deepcopy(rxs)
        out, changes = fit.fit(d, rxs, c.get("minutes"))
        assert [[r["exercise_id"], r["sets"]] for r in out] == c["fits"], c["name"]
        assert len(changes) == c["changes"] and rxs == before, c["name"]
        assert fit.estimate(d, out) == c["about"], c["name"]


def test_a_shorter_one_keeps_the_big_lifts():
    d = _week()
    rxs = d["planned"][0]["exercises"]
    full = fit.estimate(d, rxs)
    for minutes in (40, 25):
        out, changes = fit.fit(d, rxs, minutes)
        assert fit.estimate(d, out) <= minutes * 1.1 < full and changes
        assert [r["exercise_id"] for r in out][:2] == ["bench_press", "barbell_row"]
        assert all(r["sets"] >= 2 for r in out)
    assert fit.times({"session_minutes": 60}) == [60, 40, 25] and fit.times({"session_minutes": 30}) == [30]


def test_fit_session_by_place_and_time():
    d = _week()
    run(d, "set_profile", {"place": "home", "equipment": ["dumbbell", "bench"]})
    run(d, "set_profile", {"place": "gym"})
    before = copy.deepcopy(d)
    run(d, "fit_session", {"place": "home", "minutes": 30})
    ex = builtin()
    s = d["planned"][0]
    assert s["exercises"] and all(ex[r["exercise_id"]]["equipment"] in ("dumbbell", "bodyweight") for r in s["exercises"])
    text = as_text(lines(before, d, date(2026, 11, 2)))
    assert "Where: Gym → Home" in text and "Bench press: 4 × 6–8 → " in text and "left out" in text
    assert len(text.split("\n")) <= 13
    _refused(d, "fit_session", {}, "how long")


def test_a_live_workout_gets_shorter_without_touching_what_was_done():
    d = _history(_week())
    run(d, "start_session", {})
    run(d, "log_sets", {"exercise": "lateral raise", "sets": [{"load": 8, "reps": 12}]})
    run(d, "fit_session", {"minutes": 30}, now=NOW + timedelta(minutes=5))
    ids = [we["exercise_id"] for we in d["active"]["exercises"]]
    assert "db_lateral_raise" in ids
    assert len(ids) < 7 and d["active"]["exercises"][0]["sets"][0]["done"]
    assert len(d["planned"][0]["exercises"]) == 6  # the plan stays


# ---------------------------------------------------- "I can't do Saturday"


def test_a_day_that_cant_finds_the_best_free_one():
    d = _week()
    out = run(d, "move_session", {"from_date": "2026-11-07"})
    # Sunday is free with nothing beside it; Friday would be fine too but it goes on, not back.
    assert out.result["to"] == "2026-11-08" and [s["date"] for s in d["planned"]] == [TODAY, "2026-11-04", "2026-11-08"]
    run(d, "move_session", {"session_id": out.result["session_id"], "to_date": "2026-11-06"})
    assert d["planned"][-1]["date"] == "2026-11-06"
    _refused(d, "move_session", {"from_date": "2026-11-20"}, "nothing is planned")
    _refused(d, "move_session", {"to_date": "2026-10-20"}, "over")


# ------------------------------------------------------------------ it hurts


def test_taking_load_off_a_shoulder():
    d = _week()
    before = copy.deepcopy(d)
    out = run(d, "ease_off", {"where": "my left shoulder", "days": 5})
    first = {r["exercise_id"]: r["sets"] for r in d["planned"][0]["exercises"]}
    assert "ohp" not in first and first["bench_press"] == 2 and first["barbell_row"] == 4
    assert [r["sets"] for r in d["planned"][1]["exercises"]] == [4, 3]  # legs stay
    assert d["planned"][2] == before["planned"][2]  # after those days it's as it was
    assert "doctor or physio" in out.result["say"]
    _refused(d, "ease_off", {"where": "my feelings"}, "which part")


@pytest.mark.parametrize(("said", "area"), [
    ("lower back", "back"), ("back of my knee", "knee"), ("knees", "knee"), ("left shoulder blade", "shoulder"), ("wrist", "elbow"), ("hamstring", "hip"),
    ("achilles", "ankle"), ("stiff neck", "neck"), ("my heart", None), ("", None),
])
def test_where_it_hurts(said, area):
    assert fit.area_of(said) == area


def test_every_area_names_real_things():
    ids, patterns = set(builtin()), {e["pattern"] for e in builtin().values()}
    for name, a in fit._AREAS.items():
        assert (a["direct_ids"] | a["also_ids"]) <= ids, (name, (a["direct_ids"] | a["also_ids"]) - ids)
        assert (a["direct"] | a["also"]) <= patterns, (name, (a["direct"] | a["also"]) - patterns)


# --------------------------------------------------------- runs and classes


def test_a_class_a_run_and_a_sport_nobody_wrote_down():
    d = _week()
    out = run(d, "log_workout", {"exercises": [{"exercise": "Yoga class", "minutes": 45}], "how": "easy"})
    w = d["workouts"][-1]
    assert w["name"] == "Yoga" and w["duration_s"] == 2700 and w["how"] == "easy" and w["session_id"] is None
    assert "45 minutes, easy" in out.summary and "0 kg" not in out.summary and out.result["pr_count"] == 0
    assert d["planned"][0]["status"] == "planned"  # yoga isn't the upper body session
    run(d, "log_workout", {"exercises": [{"exercise": "run", "km": 5}], "duration_min": 28})
    w = d["workouts"][-1]
    assert w["duration_s"] == 1680 and w["exercises"][0]["sets"][0]["meters"] == 5000 and sci.in_short(w, d) == "5 km in 28 minutes"
    run(d, "log_workout", {"exercises": [{"exercise": "underwater hockey", "minutes": 60}]})
    assert d["workouts"][-1]["name"] == "Underwater hockey" and d["workouts"][-1]["exercises"][0]["exercise_id"] == "sport"
    _refused(d, "log_workout", {"exercises": [{"exercise": "zzz press", "reps": 8, "load": 20}]}, "zzz")
    assert "Yoga: 45 min" in to_text(d)


def test_warming_up_is_not_training():
    d = _history(_week())
    run(d, "start_session", {})
    for we in d["active"]["exercises"]:
        for s in we["sets"]:
            s["done"] = s["type"] == "warmup"
    _refused(d, "finish_session", {}, "warm-up")
    assert d["active"] and d["planned"][0]["status"] == "planned"
    run(d, "log_sets", {"exercise": "barbell row", "sets": [{"load": 60, "reps": 8}]})
    run(d, "finish_session", {})
    assert [we["exercise_id"] for we in d["workouts"][-1]["exercises"]] == ["barbell_row"]  # bench was only warmed up for
    assert d["planned"][0]["status"] == "done"


# ------------------------------------------------ several changes as one


def test_a_change_is_all_or_nothing_and_says_before_and_after():
    d = _week()
    before = copy.deepcopy(d)
    _refused(copy.deepcopy(d), "change_training", {"steps": [{"action": "move_session", "args": {"to_date": 5}}]}, "move_session")
    run(d, "change_training", {"steps": [{"action": "ease_off", "args": {"where": "shoulder"}}, {"action": "move_session", "args": {"from_date": "2026-11-04", "to_date": "2026-11-05"}}]})
    rows = lines(before, d, date(2026, 11, 2))
    assert {"session": "Upper body, today", "name": "Overhead press", "was": "3 × 8–10", "now": "left out"} in rows
    assert any(r["name"] == "Legs" and r["was"] == "Wednesday" and r["now"] == "Thursday" for r in rows)
    assert lines(d, copy.deepcopy(d), date(2026, 11, 2)) == []


# ------------------------------------------------------------ in the other apps


async def _mine(db, name="ann"):
    ann = await mk_user(db, name)
    row, _doc = await service.create_item(db, ann, "workout", title="Workout", installed_check=False)
    return ann, row


def _tool_ctx(db, user, turn=None):
    from app.chat.tools.base import ToolContext

    return ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn=turn if turn is not None else {})


async def _data(db, user) -> dict:
    return (await service.primary_file(db, user, "workout"))[1].data


async def test_a_run_without_a_plan_is_on_today_in_the_calendar_and_in_my_day(db):
    from app.calendars.extras import workouts_in
    from app.today.core import workout_section

    ann, row = await _mine(db)
    ctx = service.make_context(db, ann, row.id, SPEC)
    from app.chat.tools.training import MyTrainingTool

    out = await MyTrainingTool().run(_tool_ctx(db, ann), {"do": "did", "did": [{"what": "run", "km": 5, "minutes": 28}], "how": "steady"})
    assert "5 km in 28 minutes, steady" in out.content
    data = await _data(db, ann)
    sec = workout_section(row.id, data, ctx.today)
    assert [(s["name"], s["status"], s["detail"]) for s in sec["sessions"]] == [("Running", "done", "5 km in 28 minutes, steady")]
    got = await workouts_in(db, ann, ctx.today, ctx.today + timedelta(days=1))
    assert [(x["name"], x["done"]) for x in got if x["kind"] == "session"] == [("Running", True)]
    from app.chat.tools.crossapp import MyDayTool

    assert "workout: Running (done, 5 km in 28 minutes, steady)" in (await MyDayTool().run(_tool_ctx(db, ann), {})).content


async def test_the_coach_shows_first_and_a_yes_does_just_that(db):
    from app.chat import holds
    from app.chat.tools.base import HoldForApproval, ToolError
    from app.chat.tools.training import MyTrainingTool

    ann, row = await _mine(db)
    ctx = service.make_context(db, ann, row.id, SPEC)
    day = ctx.today
    await _plan(db, ann, row, day)
    tool = MyTrainingTool()
    look = await tool.run(_tool_ctx(db, ann), {"do": "look"})
    assert "Upper body" in look.content and "Bench press 4 × 6–8" in look.content
    was = await _data(db, ann)

    offer = {"do": "offer", "minutes": 30, "say": "Upper body in half an hour?", "button": "Make it 30 minutes", "lines": "Nothing to worry about"}
    with pytest.raises(HoldForApproval):
        await tool.run(_tool_ctx(db, ann), offer)
    args, problem = await holds.settle(db, ann, "my_training", offer, {})
    assert problem is None
    asked, _ = await holds.ask(db, ann, "my_training", args)
    head, *under = asked.split("\n")
    assert head == "Upper body in half an hour?" and "Cable curl: 3 × 10–15 → left out" in under and "Nothing to worry about" not in asked
    assert holds.meta_for("my_training", args, asked, spoken=False, outside=False)["yes"] == "Make it 30 minutes"
    assert (await _data(db, ann)) == was
    await tool.run(_tool_ctx(db, ann, {"user_approved": True}), args)
    assert len((await _data(db, ann))["planned"][0]["exercises"]) < 6

    args, problem = await holds.settle(db, ann, "my_training", {"do": "offer", "day": (day + timedelta(days=3)).isoformat()}, {})
    assert problem is None and args["steps"][0]["args"]["to_date"] and "Legs: " in args["lines"]
    args, problem = await holds.settle(db, ann, "my_training", {"do": "offer", "swap": {"from": "bench"}}, {})
    assert problem is None and args["steps"][0]["args"]["scope"] == "session"
    _args, problem = await holds.settle(db, ann, "my_training", {"do": "offer", "steps": [{"action": "delete_workout", "args": {}}]}, {})
    assert problem
    with pytest.raises(ToolError):
        await tool.run(_tool_ctx(db, ann), {"do": "offer"})
    with pytest.raises(HoldForApproval):
        await tool.run(_tool_ctx(db, ann, {"untrusted": True}), {"do": "did", "did": [{"what": "run", "minutes": 20}]})


async def _plan(db, user, row, day: date) -> None:
    from app.chat.tools.items import UseItemTool

    await UseItemTool().run(_tool_ctx(db, user), {"file_id": str(row.id), "action": "plan_week", "args": {"sessions": [
        {"date": day.isoformat(), "name": "Upper body", "exercises": UPPER},
        {"date": (day + timedelta(days=3)).isoformat(), "name": "Legs", "exercises": LOWER},
    ]}})


async def test_a_run_ticks_the_habit_that_follows_and_taking_it_back_unticks(db):
    from app.chat.tools.training import MyTrainingTool

    ann, row = await _mine(db)
    hrow, _ = await service.create_item(db, ann, "habits", title="Habits", installed_check=False)
    from app.chat.tools.items import UseItemTool

    await UseItemTool().run(_tool_ctx(db, ann), {"file_id": str(hrow.id), "action": "create_habit", "args": {"name": "Move", "follows": "workout"}})

    async def logs() -> list:
            return (await service.primary_file(db, ann, "habits"))[1].data["habits"][0].get("logs") or []

    await MyTrainingTool().run(_tool_ctx(db, ann), {"do": "did", "did": [{"what": "yoga", "minutes": 45}]})
    assert len(await logs()) == 1
    w = (await _data(db, ann))["workouts"][0]
    await UseItemTool().run(_tool_ctx(db, ann), {"file_id": str(row.id), "action": "delete_workout", "args": {"workout_id": w["id"]}})
    assert not any(x.get("value") for x in await logs())


async def test_lately_is_only_your_own(client, db):  # noqa: F811
    from app.chat.tools.training import MyTrainingTool
    from tests.test_maps_timeline import _hdr

    ann, row = await _mine(db)
    bob = await mk_user(db, "bob")
    await MyTrainingTool().run(_tool_ctx(db, ann), {"do": "did", "did": [{"what": "yoga", "minutes": 45}]})
    got = (await client.get("/api/items/k/workout/lately", headers=_hdr(ann))).json()
    assert [(w["name"], w["short"]) for w in got["workouts"]] == [("Yoga", "45 minutes")] and got["file_id"] == str(row.id)
    assert (await client.get("/api/items/k/workout/lately", headers=_hdr(bob))).json()["workouts"] == []


async def test_after_a_workout_it_says_where_else_it_counts(client, db):  # noqa: F811
    from app.chat.tools.training import MyTrainingTool
    from tests.test_maps_timeline import _hdr

    ann, _row = await _mine(db)
    await db.commit()
    url = "/api/items/k/workout/also"
    assert (await client.get(url, headers=_hdr(ann))).json() == {"habits": [], "health": False}
    habits = await client.post("/api/items/open/habits", headers=_hdr(ann))
    await client.post("/api/items/open/health", headers=_hdr(ann))
    make = f"/api/items/{habits.json()['file_id']}/actions/create_habit"
    for name, follows in (("Move", "workout"), ("Read", None)):
        made = await client.post(make, json={"args": {"name": name, **({"follows": follows} if follows else {})}}, headers=_hdr(ann))
        assert made.status_code == 200, made.text
    assert (await client.get(url, headers=_hdr(ann))).json() == {"habits": [], "health": True}
    await MyTrainingTool().run(_tool_ctx(db, ann), {"do": "did", "did": [{"what": "yoga", "minutes": 45}]})
    await db.commit()
    assert (await client.get(url, headers=_hdr(ann))).json() == {"habits": ["Move"], "health": True}


def test_the_text_of_the_day_is_the_owners():
    assert _ctx().today == datetime(2026, 11, 2).date()
