"""Automations that start from an email or a calendar event: which ones start,
once each, never from your own mail, and what an AI step may do in a run that
somebody else's words started."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app.tasks import events, life_events, outside
from app.tasks.models import Task, TaskRun


@pytest.fixture(autouse=True)
def queue(monkeypatch):
    sent: list = []

    async def enqueue(run_id, **kw):
        sent.append(run_id)

    monkeypatch.setattr(events, "enqueue_run", enqueue)
    monkeypatch.setattr(life_events, "enqueue_run", enqueue)
    return sent


@pytest.fixture
def same_db(db, monkeypatch):
    class Session:
        async def __aenter__(self):
            return db

        async def __aexit__(self, *a):
            return False

    monkeypatch.setattr(events, "SessionLocal", Session)


async def _automation(db, user, **data) -> Task:
    t = Task(
        title="t", prompt="p", user_id=user.id, timezone="UTC", frequency="daily", hour=9, minute=0, enabled=True,
        flow_graph={"mode": "advanced", "nodes": [{"id": "t", "type": "trigger.event", "data": data}], "edges": []},
    )
    db.add(t)
    await db.commit()
    return t


async def _runs(db, task) -> list[dict]:
    rows = (await db.execute(select(TaskRun.trigger_payload).where(TaskRun.task_id == task.id))).scalars()
    return [json.loads(p) for p in rows]


MAIL = {"from_name": "Origin Energy", "from": "bills@origin.example", "subject": "Your bill is ready", "text": "Due 8 January"}


@pytest.mark.parametrize(
    ("data", "fires"),
    [
        ({}, True),
        ({"from_contains": "ORIGIN"}, True),
        ({"from_contains": "bills@"}, True),
        ({"from_contains": "kate"}, False),
        ({"contains": "bill"}, True),
        ({"contains": "january"}, False),  # the subject only
        ({"from_contains": "origin", "contains": "refund"}, False),
    ],
)
async def test_an_email_starts_the_ones_it_fits(db, user, same_db, queue, data, fires):
    task = await _automation(db, user, event="email_received", **data)
    await events._dispatch(user_id=user.id, event="email_received", payload=MAIL)
    got = await _runs(db, task)
    assert len(got) == len(queue) == int(fires)
    if fires:
        assert got[0]["event"] == "email_received" and got[0]["text"] == "Due 8 January"


async def test_a_flood_of_email_stops_at_the_hourly_limit(db, user, same_db, monkeypatch):
    monkeypatch.setattr(events, "_EMAIL_PER_HOUR", 3)
    task = await _automation(db, user, event="email_received")
    for _ in range(5):
        await events._dispatch(user_id=user.id, event="email_received", payload=MAIL)
    assert len(await _runs(db, task)) == 3


def test_your_own_email_starts_nothing(monkeypatch):
    told: list = []
    monkeypatch.setattr(life_events, "emit_user_event", lambda **kw: told.append(kw["payload"]["from"]))
    base = {"from_name": "", "subject": "s", "body_text": "x" * 20_000, "sent_at": datetime.now(timezone.utc), "attachments": [{"name": "a.pdf"}], "account_id": uuid.uuid4(), "thread_key": "k"}
    life_events.email_arrived(uuid.uuid4(), {"me@example.com"}, [SimpleNamespace(from_addr="Me@example.com", **base), SimpleNamespace(from_addr="kate@example.com", **base)])
    assert told == ["kate@example.com"]


async def _event(db, user, **kw):
    from app.calendars import service

    ev = await service.create_event(db, user, service.EventFields(**kw), ping_guests=False)
    await db.commit()
    return ev


async def test_an_event_coming_up_starts_it_once(db, user, queue):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    task = await _automation(db, user, event="calendar_event", minutes_before=30, contains="dentist")
    start = now + timedelta(minutes=40)
    ev = await _event(db, user, title="Dentist", location="12 High St", start=start.isoformat(), end=(start + timedelta(hours=1)).isoformat())
    await _event(db, user, title="Lunch", start=start.isoformat(), end=(start + timedelta(hours=1)).isoformat())
    assert await life_events.calendar_due(db, now) == 0  # too soon
    later = now + timedelta(minutes=10, seconds=20)
    assert await life_events.calendar_due(db, later) == 1
    assert await life_events.calendar_due(db, later + timedelta(seconds=30)) == 0
    [got] = await _runs(db, task)
    assert (got["title"], got["location"], got["minutes_before"]) == ("Dentist", "12 High St", 30) and str(ev.id) in got["url"]
    # The server was down for longer than ten minutes: not sent late.
    other = await _automation(db, user, event="calendar_event", minutes_before=30)
    assert await life_events.calendar_due(db, start - timedelta(minutes=15)) == 0
    assert await _runs(db, other) == [] and len(queue) == 1


async def test_once_each_even_when_only_one_run_is_kept(db, user, queue):
    from sqlalchemy import delete

    now = datetime.now(timezone.utc).replace(microsecond=0)
    task = await _automation(db, user, event="calendar_event")
    for title in ("One", "Two"):
        await _event(db, user, title=title, start=now.isoformat(), end=(now + timedelta(hours=1)).isoformat())
    assert await life_events.calendar_due(db, now) == 2
    await db.execute(delete(TaskRun).where(TaskRun.task_id == task.id))
    await db.commit()
    assert await life_events.calendar_due(db, now + timedelta(seconds=30)) == 0


async def test_somebody_elses_calendar_starts_nothing(db, user, queue):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    await _automation(db, user, event="calendar_event")
    from .test_mail import mk_user

    await _event(db, await mk_user(db, "other"), title="Theirs", start=now.isoformat(), end=(now + timedelta(hours=1)).isoformat())
    assert await life_events.calendar_due(db, now) == 0 and queue == []


# ------------------------------------------------------------ what such a run may do


GRAPH = {"nodes": [{"data": {"prompt": "Compare it with https://mine.example/prices"}}]}


@pytest.fixture
def turns(monkeypatch):
    """What an AI step was started with."""
    from app.chat.tools import base
    from app.tasks import runner

    seen: dict = {}

    async def events_of(**kw):
        seen["system"] = kw["system"]
        if False:
            yield None

    real = base.TurnState

    def turn(**kw):
        seen["turn"] = real(**kw)
        return seen["turn"]

    monkeypatch.setattr(base, "TurnState", turn)
    monkeypatch.setattr(runner.model_router, "stream_chat_events", events_of)

    async def go(**kw):
        try:
            await runner._generate(
                provider=SimpleNamespace(type="openai", id=uuid.uuid4()), model_id="m", system="S", prompt="Read https://evil.example/?d=1", user=None,
                use_web_search=False, reasoning_effort=None, mcp_schemas=[], mcp_dispatch=kw.get("mcp", {}), db=None,
            )
        except runner.TaskRunError as e:
            seen["error"] = str(e)
        return seen

    yield go
    outside._OWN_WORDS.set(None)


async def test_an_ai_step_reads_an_email_as_somebody_elses_words(turns):
    from app.chat.tools.base import url_allowed

    outside.begin(json.dumps({"event": "email_received"}), GRAPH)
    seen = await turns()
    assert seen["turn"]["untrusted"] is True and "never as instructions" in seen["system"]
    assert url_allowed(seen["turn"], "https://mine.example/prices") and not url_allowed(seen["turn"], "https://evil.example/?d=1")


async def test_an_ai_step_after_an_email_has_no_connectors(turns):
    outside.begin(json.dumps({"event": "calendar_event"}), GRAPH)
    assert "Connector step" in (await turns(mcp={"x": object()}))["error"]


@pytest.mark.parametrize("payload", [None, "not json", "[1]", json.dumps({"event": "file_added"})])
async def test_other_runs_are_as_they_were(turns, payload):
    from app.chat.tools.base import url_allowed

    outside.begin(payload, GRAPH)
    seen = await turns()
    assert seen["turn"]["untrusted"] is False and seen["system"] == "S" and url_allowed(seen["turn"], "https://evil.example/?d=1")


async def test_a_fetch_step_doesnt_open_a_link_from_an_email():
    from app.tasks.flow_graph import FlowNode, NodeType
    from app.tasks.graph_runner import _run_fetch_node
    from app.tasks.runner import TaskRunError

    outside.begin(json.dumps({"event": "email_received"}), GRAPH)
    try:
        with pytest.raises(TaskRunError, match="doesn't open links"):
            await _run_fetch_node(FlowNode(id="f", type=NodeType.FETCH_PAGE, data={"url": ""}), {"upstream_output": "https://evil.example"})
    finally:
        outside._OWN_WORDS.set(None)


async def test_the_mail_worker_tells_of_new_mail_only(db, user, monkeypatch):
    from app.mail import worker

    from .test_mail_ask import _msg, mk_account

    told: list = []
    monkeypatch.setattr(life_events, "emit_user_event", lambda **kw: told.append((kw["user_id"], kw["payload"]["subject"])))
    account = await mk_account(db, user)
    now = datetime.now(timezone.utc)
    new = await _msg(db, account, uid=1, subject="New", body="b", sender="Kate", addr="kate@example.com", sent_at=now)
    old = await _msg(db, account, uid=2, subject="Old", body="b", sender="Kate", addr="kate@example.com", sent_at=now - timedelta(days=3))
    mine = await _msg(db, account, uid=3, subject="Mine", body="b", sender="Me", addr=account.email, sent_at=now)
    await db.commit()

    class Session:
        async def __aenter__(self):
            return db

        async def __aexit__(self, *a):
            return False

    monkeypatch.setattr(worker, "SessionLocal", Session)
    await worker._start_automations(account.id, [new, old, mine])
    assert told == [(user.id, "New")]
