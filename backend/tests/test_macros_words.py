"""Macros by a few words: which saved meal, how much, and which day
(app/items/kinds/meals/{match,quick}.py). Sentences, and what they do."""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.items.kinds.meals import SPEC, match, quick
from app.items.kinds.meals.models import hydrate
from app.items.spec import ItemContext

TZ = ZoneInfo("Australia/Sydney")
NOW = datetime(2026, 12, 29, 8, 5, tzinfo=TZ)  # a Tuesday morning


def food(name: str, kcal: float = 100, **kw) -> dict:
    return {"name": name, "n": {"kcal": kcal, "protein": 5, "carbs": 10, "fat": 3}, **kw}


MEALS = [
    {"id": "m1", "name": "Usual breakfast", "slot": "breakfast", "items": [food("Egg", 140, amount=2), food("Toast"), food("Butter", 50)], "nicknames": ["brekkie bowl"]},
    {"id": "m2", "name": "Green smoothie", "slot": "snacks", "items": [food("Smoothie", 310)]},
    {"id": "m3", "name": "Chicken bowl", "slot": "lunch", "items": [food("Chicken", 250), food("Rice", 200)], "nicknames": ["chook bowl"]},
    {"id": "m4", "name": "Eggs on toast", "slot": "breakfast", "items": [food("Egg", 140), food("Toast")]},
    {"id": "m5", "name": "2 minute noodles", "slot": None, "items": [food("Noodles", 380)]},
    {"id": "m6", "name": "Protein shake", "slot": "snacks", "items": [food("Shake", 220)], "nicknames": ["shake"]},
    {"id": "m7", "name": "Tuna sandwich", "slot": "lunch", "items": [food("Tuna sandwich", 420)]},
]


def ctx(now: datetime = NOW) -> ItemContext:
    return ItemContext(db=None, user=None, file_id=None, now=now, tz=TZ, day_ends_at=SPEC.day_ends_at)  # type: ignore[arg-type]


def data(meals=MEALS, **days) -> dict:
    return hydrate(SPEC.validate({"meals": meals, "days": {k.replace("_", "-").lstrip("d"): v for k, v in days.items()}}))


def did(text: str, d: dict | None = None, now: datetime = NOW, **kw):
    """What a sentence does, short: [("m1", 0.5, "2026-12-28", "lunch")]."""
    got = quick.read(text, d or data(), ctx(now), **kw)
    if got is None:
        return None
    if got.choices:
        return {c["id"] for c in got.choices}
    return [(a.args.get("meal"), a.args.get("servings", 1), a.args.get("date"), a.args.get("slot")) if a.action == "log_saved_meal" else (a.action, a.args) for a in got.acts] or got.says


Y = "2026-12-28"


@pytest.mark.parametrize(
    ("text", "want"),
    [
        # the owner's own sentences
        ("log my usual breakfast", [("m1", 1, None, None)]),
        ("my smoothie", [("m2", 1, None, None)]),
        ("half a chicken bowl", [("m3", 0.5, None, None)]),
        # said another way
        ("Log my usual breakfast.", [("m1", 1, None, None)]),
        ("I had my usual breakfast", [("m1", 1, None, None)]),
        ("I’ve just had my usual breakfast", [("m1", 1, None, None)]),
        ("hey can you log my usual breakfast please?", [("m1", 1, None, None)]),
        ("could you please log my usual breakfast", [("m1", 1, None, None)]),
        ("the usual breakfast again", [("m1", 1, None, None)]),
        ("my usual breakfast thanks", [("m1", 1, None, None)]),
        ("I'm having my green smoothie", [("m2", 1, None, None)]),
        ("had a chicken bowl for lunch", [("m3", 1, None, "lunch")]),
        ("I ate a tuna sandwich at 12:30", [("m7", 1, None, None)]),
        ("log my smoothie to my food diary", [("m2", 1, None, None)]),
        ("add my protein shake", [("m6", 1, None, None)]),
        # nicknames
        ("log brekkie bowl", [("m1", 1, None, None)]),
        ("I had my chook bowl", [("m3", 1, None, None)]),
        ("log my shake", [("m6", 1, None, None)]),
        # small spelling mistakes
        ("log my usual brekfast", [("m1", 1, None, None)]),
        ("my green smoothy", [("m2", 1, None, None)]),
        ("i had a chiken bowl", [("m3", 1, None, None)]),
        ("log my protien shake", [("m6", 1, None, None)]),
        ("log tuna sandwhich", [("m7", 1, None, None)]),
        ("half a chicken bowls", [("m3", 0.5, None, None)]),
        # how much
        ("half of my chicken bowl", [("m3", 0.5, None, None)]),
        ("I had half my usual breakfast", [("m1", 0.5, None, None)]),
        ("one and a half chicken bowls", [("m3", 1.5, None, None)]),
        ("1.5 chicken bowls", [("m3", 1.5, None, None)]),
        ("½ chicken bowl", [("m3", 0.5, None, None)]),
        ("two green smoothies", [("m2", 2, None, None)]),
        ("log 2 protein shakes", [("m6", 2, None, None)]),
        ("double chicken bowl", [("m3", 2, None, None)]),
        ("log my green smoothie x2", [("m2", 2, None, None)]),
        ("a quarter of a chicken bowl", [("m3", 0.25, None, None)]),
        ("another green smoothie", [("m2", 1, None, None)]),
        ("2 serves of chicken bowl", [("m3", 2, None, None)]),
        # a number that is part of the name isn't an amount
        ("log 2 minute noodles", [("m5", 1, None, None)]),
        ("half my 2 minute noodles", [("m5", 0.5, None, None)]),
        # another day, only when they say so
        ("log my usual breakfast for yesterday", [("m1", 1, Y, None)]),
        ("I forgot to log dinner yesterday", None),
        ("I had my chicken bowl last night", [("m3", 1, Y, "dinner")]),
        ("yesterday I had my green smoothie", [("m2", 1, Y, None)]),
        ("I had a chicken bowl on sunday", [("m3", 1, "2026-12-27", None)]),
        ("log my usual breakfast for the day before yesterday", [("m1", 1, "2026-12-27", None)]),
        ("I had my chicken bowl for lunch yesterday", [("m3", 1, Y, "lunch")]),
        ("my usual breakfast this morning", [("m1", 1, None, None)]),
        ("I had my chicken bowl today", [("m3", 1, None, None)]),
        # more than one
        ("my usual breakfast and a green smoothie", [("m1", 1, None, None), ("m2", 1, None, None)]),
        ("half a chicken bowl and my shake for lunch", [("m3", 0.5, None, "lunch"), ("m6", 1, None, "lunch")]),
    ],
)
def test_a_sentence_logs_the_meal_it_names(text, want):
    assert did(text) == want


@pytest.mark.parametrize(
    "text",
    [
        # questions and talk about a meal
        "what's in my usual breakfast", "how many calories in my green smoothie?", "did I log my usual breakfast?", "is a chicken bowl healthy?",
        "my usual breakfast was too big", "I usually have a green smoothie", "I love my green smoothie", "green smoothie recipe",
        "tell me about the chicken bowl", "why is my usual breakfast 400 calories", "should I have my chicken bowl",
        # another job than logging
        "don't log my usual breakfast", "delete my green smoothie", "change my usual breakfast", "save this as my usual breakfast", "add cheese to my usual breakfast",
        "make my usual breakfast bigger", "remind me to have my protein shake", "add green smoothie to the shopping list", "plan a chicken bowl for friday's dinner party",
        "rename chicken bowl", "I didn't have my usual breakfast", "skip my usual breakfast", "log my run", "log my usual walk", "log my weight",
        # with something else in it: a model reads those
        "my usual breakfast and a coffee", "my usual breakfast without the butter", "chicken bowl with extra rice", "a small chicken bowl", "I had my usual breakfast but no toast",
        "my green smoothie with protein powder",
        # another food that only looks like it
        "I had a chicken salad", "log a chicken burger", "log chicken", "I had chicken", "had some toast", "log an egg", "log a tuna salad", "log a bowl", "I had fish and chips",
        "log a green tea", "I had a chicken pie",
        # a name by itself in a chat could be about anything
        "green smoothie", "chicken bowl", "eggs on toast", "protein shake",
        # nothing
        "", "   ", "breakfast", "log breakfast", "lunch", "log it", "yes", "half",
    ],
)
def test_and_these_are_left_alone(text):
    assert did(text) is None


def test_in_macros_own_box_a_name_is_enough():
    for text, mid in (("green smoothie", "m2"), ("chicken bowl", "m3"), ("smoothie", "m2"), ("eggs on toast", "m4"), ("usual breakfast", "m1"), ("brekkie bowl", "m1")):
        assert did(text, loose=True) == [(mid, 1, None, None)], text
    for text in ("toast", "chicken", "two eggs, toast and a burger", "burger", "a coffee"):
        assert did(text, loose=True) is None, text


def test_two_that_could_be_meant_are_asked_about():
    two = [*MEALS, {"id": "m8", "name": "Berry smoothie", "slot": "breakfast", "items": [food("Berries")]}]
    assert did("log my smoothie", data(two)) == {"m2", "m8"}
    assert did("half my smoothie", data(two)) == {"m2", "m8"}
    assert did("log my berry smoothie", data(two)) == [("m8", 1, None, None)]
    bowls = [*MEALS, {"id": "m9", "name": "Salmon bowl", "slot": "dinner", "items": [food("Salmon")]}]
    assert did("log my bowl", data(bowls)) == {"m1", "m3", "m9"} and did("log a bowl", data(bowls)) is None
    got = quick.read("half my smoothie yesterday", data(two), ctx())
    assert got and got.then == {"date": Y, "servings": 0.5}
    assert quick.ask_which(got.choices, 0.5).startswith("Which one, for half: ")
    for answer, mid in (("the green one", "m2"), ("berry", "m8"), ("Berry smoothie please", "m8"), ("the first one", got.choices[0]["id"]), ("the second", got.choices[1]["id"])):
        assert quick.pick(answer, got.choices)["id"] == mid
    for answer in ("smoothie", "neither", "what's in them", "the third one"):
        assert quick.pick(answer, got.choices) is None


def test_the_usual_goes_by_the_time_of_day_and_what_they_have_most():
    meals = [
        {"id": "a", "name": "Porridge", "slot": "breakfast", "items": [food("Oats")]},
        {"id": "b", "name": "Yoghurt and berries", "slot": "breakfast", "items": [food("Yoghurt")]},
        {"id": "c", "name": "Soup", "slot": "lunch", "items": [food("Soup")]},
    ]
    assert did("log my usual lunch", data(meals)) == [("c", 1, None, "lunch")] or did("log my usual lunch", data(meals)) == [("c", 1, None, None)]
    assert did("log my usual breakfast", data(meals)) == {"a", "b"}
    assert did("log my usual dinner", data(meals)) is None
    entry = {"id": "e", "slot": "breakfast", "name": "Oats", "group": "g1", "meal_id": "a", "meal_name": "Porridge", "n": {"kcal": 1}}
    often = {f"d2026_12_{n}": {"entries": [{**entry, "id": f"e{n}", "group": f"g{n}"}]} for n in range(20, 26)}
    assert did("log my usual breakfast", data(meals, **often)) == [("a", 1, None, None)]
    assert did("my usual", data(meals, **often)) == [("a", 1, None, None)]  # it's 8 in the morning
    assert did("the usual", data(meals, **often), NOW.replace(hour=13)) == [("c", 1, None, None)]


def test_same_as_yesterday_puts_yesterdays_food_on_today():
    def e(i, slot):
        return {"id": i, "slot": slot, "name": i, "n": {"kcal": 100}}

    d = data(d2026_12_28={"entries": [e("e1", "breakfast"), e("e2", "lunch"), e("e3", "dinner")]}, d2026_12_26={"entries": [e("e4", "dinner")]})
    everything = [("copy_day", {"from_date": Y, "to_date": "2026-12-29"})]
    for text in ("same as yesterday", "the same as yesterday please", "I had the same as yesterday", "same again as yesterday", "copy yesterday", "same thing as yesterday", "log the same as yesterday"):
        assert did(text, d) == everything, text
    for text in ("same breakfast as yesterday", "I had the same breakfast as yesterday", "yesterday's breakfast again", "copy yesterday's breakfast", "same as yesterday for breakfast"):
        assert did(text, d) == [("copy_day", {"from_date": Y, "to_date": "2026-12-29", "slots": ["breakfast"]})], text
    assert did("same dinner as saturday", d) == [("copy_day", {"from_date": "2026-12-26", "to_date": "2026-12-29", "slots": ["dinner"]})]
    assert did("same as last night", d) == [("copy_day", {"from_date": Y, "to_date": "2026-12-29", "slots": ["dinner"]})]
    # Another day to put it on, only when they say one.
    assert did("same as saturday for sunday", d) == [("copy_day", {"from_date": "2026-12-26", "to_date": "2026-12-27"})]
    assert "already something in dinner yesterday" in did("same as saturday for yesterday", d)
    # Nothing there: said, and nothing is made up.
    assert "nothing" in did("same as friday", d) and "Fri 25 Dec" in did("same as friday", d)
    # What they had already today isn't put in twice.
    d["days"]["2026-12-29"] = {"entries": [{**e("e9", "breakfast")}], "water_ml": 0, "note": "", "complete": False}
    assert did("same as yesterday", d) == [("copy_day", {"from_date": Y, "to_date": "2026-12-29", "slots": ["lunch", "dinner"]})]


def test_until_three_in_the_morning_it_is_still_the_evening_before():
    late = datetime(2026, 12, 30, 1, 20, tzinfo=TZ)
    assert ctx(late).today.isoformat() == "2026-12-29" and ctx(late.replace(hour=3)).today.isoformat() == "2026-12-30"
    assert did("log my green smoothie", now=late) == [("m2", 1, None, None)]
    assert did("log my green smoothie for yesterday", now=late) == [("m2", 1, Y, None)]


def test_water():
    for text, ml in (("log a glass of water", 250), ("I drank 2 glasses of water", 500), ("500 ml of water", 500), ("had half a litre of water", 500), ("1.5l water", 1500), ("log 2 cups of water", 480)):
        assert did(text, loose=not text.startswith(("log", "I", "had"))) == [("log_water", {"ml": ml})], text
    assert did("I drank a glass of water yesterday") == [("log_water", {"ml": 250, "date": Y})]
    for text in ("a glass of water", "how much water should I drink", "log a glass of wine", "water the plants", "log water"):
        assert did(text) is None, text


def test_only_one_egg_changes_what_was_just_logged():
    d = data(d2026_12_29={"entries": [
        {"id": "e1", "slot": "breakfast", "name": "Egg, whole", "amount": 2, "group": "g1", "n": {"kcal": 140}},
        {"id": "e2", "slot": "breakfast", "name": "Bread, white", "group": "g1", "n": {"kcal": 80}},
        {"id": "e3", "slot": "lunch", "name": "Chicken", "group": "g2", "meal_id": "m3", "meal_name": "Chicken bowl", "n": {"kcal": 450}},
    ]})
    for text in ("actually only one egg", "only one egg", "it was just 1 egg", "no, one egg actually", "sorry, it was only one egg"):
        assert did(text, d, just="g1") == [("edit_entry", {"entry_id": "e1", "amount": 1})], text
    for text in ("make that half", "actually only half of it", "it was only half", "make it a half"):
        assert did(text, d, just="g2") == [("change_logged", {"logged": "g2", "servings": 0.5})], text
    assert did("make that double", d, just="g2") == [("change_logged", {"logged": "g2", "servings": 2})]
    assert did("only one egg", d) is None  # nothing was just logged
    for text in ("one egg", "actually I had a burger", "only one banana", "that was nice"):
        assert did(text, d, just="g1") is None, text


def test_spelling_mistakes_never_turn_one_food_into_another():
    for said, name in (("cake", "coke"), ("bean", "beef"), ("steak", "steam"), ("beer", "beef"), ("roast", "toast"), ("corn", "cord"), ("cherry", "chevre"), ("lime", "lamb")):
        assert match.same_word(said, name) == 0, (said, name)
    for said, name in (("smothie", "smoothie"), ("brekafast", "breakfast"), ("chiken", "chicken"), ("sandwhich", "sandwich"), ("lasagna", "lasagne")):
        assert match.same_word(said, name) > 0, (said, name)


def test_a_model_that_gives_a_vague_name_is_told_what_fits():
    assert match.find(MEALS, "m3").meal["id"] == "m3" and match.find(MEALS, "CHICKEN  bowl").sure
    assert match.find(MEALS, "curry").meal is None and not match.find(MEALS, "curry").choices
    assert not match.find(MEALS, "smoothie").sure and match.find(MEALS, "smoothie").meal["id"] == "m2"
