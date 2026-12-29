"""An app's assistant logs on today, unless the person names another day.

Owner report 2026-12-28: "I had my morning shake" on Monday went to Saturday
26 December, because the conversation above it was Saturday's."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from app.items import days
from app.items.registry import get_spec
from app.items.spec import ItemContext
from tests.test_item_ai_live import _meals, _Model, _turn
from tests.test_item_meals import client  # noqa: F401

NOW = datetime(2026, 12, 28, 9, 30, tzinfo=ZoneInfo("Australia/Sydney"))


def _ctx(said: str | None, now: datetime = NOW) -> ItemContext:
    return ItemContext(db=None, user=None, file_id=None, now=now, tz=now.tzinfo, said=said)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "text",
    [
        "yesterday I had pizza", "a beer last night", "log eggs for Friday", "2 days ago", "the other day", "on the 26th", "26 Dec: toast",
        "December 26 I ran 5 km", "add it to 2026-12-26", "for 26/12", "I did it Mon, Tue and Wed", "every day this week", "on Boxing Day",
        "the day before yesterday", "I’ve had it for 3 days", "over the weekend", "ayer comí arroz",
        "I forgot to log dinner yesterday", "move it to yesterday", "yesterday's dinner was pizza", "the same as Monday, for yesterday", "copy lunch to Tuesday",
    ],
)
def test_words_that_name_a_day(text):
    assert days.names_a_day(text)


@pytest.mark.parametrize(
    "text",
    [
        "I had my morning shake", "I just had 2 eggs and toast for breakfast", "tonight's dinner was a burger", "I sat down with a coffee",
        "3 sets of 8 at 80", "1/2 a cup of milk", "another one", "at 10:30 I had a flat white", "I ran 5.2 km in the sun", "same again", "",
        # Only where to copy from: the food is for today.
        "same as yesterday", "same breakfast as Monday", "the same lunch I had on Tuesday", "yesterday's breakfast again", "copy yesterday",
        "I had yesterday's leftovers", "leftover curry from last night", "the sandwich I bought yesterday",
    ],
)
def test_words_that_name_none(text):
    assert not days.names_a_day(text)


def test_only_their_words_and_a_question_just_before_count():
    assert not days.names_a_day(days.words("a banana too", [("user", "eggs"), ("assistant", "Logged on Saturday 26 December.")]))
    assert days.names_a_day(days.words("yes", [("user", "eggs"), ("assistant", "Was that yesterday?")]))
    assert days.names_a_day(days.words("and a banana", [("user", "yesterday I had eggs"), ("assistant", "Logged.")]))


@pytest.mark.parametrize(
    ("kind", "action", "args"),
    [
        ("meals", "log_foods", {"date": "2026-12-26", "items": []}),
        ("meals", "copy_day", {"from_date": "2026-12-26", "to_date": "yesterday"}),
        ("health", "log_metrics", {"readings": [{"metric": "weight", "value": 80}, {"metric": "mood", "value": 3, "at": "2026-12-26T08:00:00+11:00"}]}),
        ("health", "log_dose", {"doses": [{"med": "all", "day": "2026-12-27"}]}),
        ("habits", "log_habits", {"entries": [{"habit": "Read", "day": "2026-12-26"}]}),
        ("workout", "log_workout", {"date": "2026-12-26"}),
        ("journal", "add_entry", {"date": "2026-12-26"}),
    ],
)
def test_another_day_needs_their_word(kind, action, args):
    with pytest.raises(days.AnotherDay, match="Monday 2026-12-28"):
        days.check(_ctx("I had my morning shake"), kind, action, args, {})
    days.check(_ctx("that was on Saturday or Sunday"), kind, action, args, {})
    days.check(_ctx(None), kind, action, args, {})  # the page itself, where you pick the day


def test_today_said_any_way_is_fine():
    for args in ({}, {"date": None}, {"date": "today"}, {"date": "2026-12-28"}):
        days.check(_ctx("toast"), "meals", "log_foods", args, {})
    days.check(_ctx("80 kg"), "health", "log_metrics", {"readings": [{"at": "2026-12-27T21:00:00Z"}]}, {})  # this morning, in UTC
    days.check(_ctx("eggs"), "meals", "copy_day", {"from_date": "2026-12-26"}, {})  # what is copied may be older
    late = NOW.replace(hour=0, minute=20)
    days.check(_ctx("took it at 10 pm", late), "health", "log_dose", {"doses": [{"at": "2026-12-27T22:00:00+11:00"}]}, {})
    days.check(_ctx("read", late), "habits", "log_habit", {"habit": "Read", "day": "2026-12-27"}, {"settings": {"day_ends_at": 3}})


def test_every_action_and_argument_named_exists():
    for kind, actions in days.LOGS.items():
        spec = get_spec(kind)
        assert spec is not None
        for name, keys in actions.items():
            action = spec.action(name)
            assert action is not None and action.writes, name
            schema = str(action.params.model_json_schema())
            assert all(f"'{k}'" in schema for k in keys), (name, keys)


# --------------------------------------------------------------- a whole turn


def _food(**kw) -> tuple[str, dict]:
    return ("log_foods", {"slot": "breakfast", "items": [{"name": "Morning shake", "kcal": 300, "protein": 30, "carbs": 30, "fat": 6}], **kw})


async def _older_thread(db, user, fid: str, ago: timedelta) -> datetime:
    from app.items import ai, service

    at = datetime.now(timezone.utc) - ago
    rows = [
        {"role": "user", "content": "I had my morning shake", "at": at.isoformat()},
        {"role": "assistant", "content": "Logged to today (Sat 26 Dec). Was it with milk?", "at": at.isoformat()},
    ]
    await service.set_state(db, uuid.UUID(fid), ai._thread_key(user), rows)
    await db.commit()
    return at


async def test_a_conversation_from_saturday_does_not_move_mondays_breakfast(client, db, user, monkeypatch):  # noqa: F811
    from app.items import service

    fid = await _meals(client, user)
    at = await _older_thread(db, user, fid, timedelta(days=2))
    now = service.make_context(db, user, uuid.UUID(fid), get_spec("meals")).now
    then = at.astimezone(now.tzinfo)
    fake = _Model([{"tools": [_food(date=then.date().isoformat())]}, {"tools": [_food()]}, {"text": "Logged."}])
    events = await _turn(db, user, fid, "I had my morning shake", fake, monkeypatch)

    assert {d for d, v in events[-1]["data"]["days"].items() if v["entries"]} == {now.date().isoformat()}
    # It put itself right; the person sees one line, not a complaint.
    assert [(e["ok"], e["name"]) for e in events if e["type"] == "action"] == [(True, "log_foods")]
    first = fake.calls[0]["messages"]
    assert first[0]["content"].startswith(f"[Sent on {then:%A %d %B %Y}]")
    assert f"Today is {now:%A %d %B %Y}" in first[2]["content"] and first[2]["content"].endswith("I had my morning shake")
    # The notes about days are for the model only.
    from app.items import ai

    assert (await ai.load_thread(db, uuid.UUID(fid), user))[2]["content"] == "I had my morning shake"


async def test_yesterday_is_logged_on_yesterday_and_says_so(client, db, user, monkeypatch):  # noqa: F811
    from app.items import service

    fid = await _meals(client, user)
    day = service.make_context(db, user, uuid.UUID(fid), get_spec("meals")).today - timedelta(days=1)
    events = await _turn(db, user, fid, "I forgot my shake yesterday", _Model([{"tools": [_food(date="yesterday")]}, {"text": "Logged."}]), monkeypatch)

    assert {d for d, v in events[-1]["data"]["days"].items() if v["entries"]} == {day.isoformat()}
    line = next(e["summary"] for e in events if e["type"] == "action")
    assert f" on {day:%a} {day.day} {day:%b}" in line


async def test_a_food_from_the_list_needs_no_name(client, db, user, monkeypatch):  # noqa: F811
    fid = await _meals(client, user)
    events = await _turn(
        db, user, fid, "an egg", _Model([{"tools": [("log_foods", {"items": [{"food_id": "b:egg"}]})]}, {"text": "Logged."}]), monkeypatch
    )
    assert events[-1]["changed"] and next(e for e in events if e["type"] == "action")["ok"]


async def test_the_main_chat_keeps_to_it_too(client, db, user):  # noqa: F811
    from app.chat.tools.base import ToolContext, ToolError, TurnState
    from app.chat.tools.items import UseItemTool

    fid = await _meals(client, user)
    args = {"file_id": fid, "action": "log_foods", "args": _food(date="yesterday")[1]}

    def ctx(said: str) -> ToolContext:
        turn = TurnState(untrusted=False, said=said)
        return ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn=turn)

    with pytest.raises(ToolError, match="names no other day"):
        await UseItemTool().run(ctx("I had my morning shake"), args)
    assert " on " in (await UseItemTool().run(ctx("I had it yesterday"), args)).content
