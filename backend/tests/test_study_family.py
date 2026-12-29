"""The weekly line to somebody at home, and Study from a chat."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from app.study import base, family, service
from app.study.models import StudyConcept, StudyMisconception, StudyWatcher
from tests import study_kit as kit
from tests.test_study_api import API, H, client, mk_user, model  # noqa: F401

FAMILY = f"{API}/family"
SUNDAY = datetime(2026, 12, 27, 20, 30, tzinfo=timezone.utc)  # Sunday evening


async def learned(db, u, title="Fractions", n=2):
    s = await kit.make_subject(db, u, title=title)
    rows = await base.concepts_of(db, s.id)
    for c in rows[:n]:
        c.state, c.mastery, c.mastered_at, c.last_seen_at, c.evidence_count = "mastered", 0.9, base.now(), base.now(), 3
        service._schedule(c, "lesson", u)
    s.last_studied_at = base.now()
    await db.commit()
    return s, rows


async def test_off_until_they_turn_it_on_and_both_see_the_same_line(client, db, model):  # noqa: F811
    kid, mum, admin = await mk_user(db, "kid"), await mk_user(db, "mum"), await mk_user(db, "root", role="admin")
    _s, rows = await learned(db, kid)
    db.add(StudyMisconception(subject_id=rows[0].subject_id, concept_id=rows[0].id, key="k", label="Adds the bottoms", detail="secret detail"))
    await db.commit()
    v = (await client.get(FAMILY, headers=H(kid))).json()
    assert v["shared_with"] == [] and {p["name"] for p in v["can"]} >= {mum.username}
    assert rows[0].title in v["line"] and "Learned" in v["line"]
    for who in (mum, admin):
        assert (await client.get(FAMILY, headers=H(who))).json()["from"] == []

    r = await client.put(FAMILY, json={"user_ids": [str(mum.id)]}, headers=H(kid))
    assert r.status_code == 200 and r.json()["shared_with"] == [str(mum.id)]
    seen = (await client.get(FAMILY, headers=H(mum))).json()["from"]
    assert seen == [{"id": str(kid.id), "name": kid.username, "line": r.json()["line"]}]
    assert "secret" not in json.dumps(seen) and "%" not in json.dumps(seen)  # one line: no scores, no answers
    assert (await client.get(FAMILY, headers=H(admin))).json()["from"] == []
    # The one who sees it can't add themself, or anybody else.
    assert (await client.get(FAMILY, headers=H(mum))).json()["shared_with"] == []

    # Off again, at once.
    await client.put(FAMILY, json={"user_ids": []}, headers=H(kid))
    assert (await client.get(FAMILY, headers=H(mum))).json()["from"] == []


async def test_only_somebody_who_lives_here(client, db, model):  # noqa: F811
    kid, mum, guest = await mk_user(db, "kid"), await mk_user(db, "mum"), await mk_user(db, "guest")
    guest.lives_here = False
    await db.commit()
    assert (await client.put(FAMILY, json={"user_ids": [str(guest.id)]}, headers=H(kid))).status_code == 403
    assert (await client.put(FAMILY, json={"user_ids": [str(uuid.uuid4())]}, headers=H(kid))).status_code == 403
    assert (await client.get(FAMILY, headers=H(guest))).json() == {"can": [], "shared_with": [], "line": "", "from": []}
    await learned(db, kid)
    await client.put(FAMILY, json={"user_ids": [str(mum.id)]}, headers=H(kid))
    mum.lives_here = False  # moved out: it stops by itself
    await db.commit()
    assert (await client.get(FAMILY, headers=H(mum))).json()["from"] == []


async def test_the_week_is_told_once_on_sunday_evening(db, model, monkeypatch):  # noqa: F811
    from app.notifications import dispatch

    sent = []

    async def notify(**kw):
        sent.append(kw)

    monkeypatch.setattr(dispatch, "notify_user", notify)
    kid, mum = await mk_user(db, "kid"), await mk_user(db, "mum")
    await family.share_with(db, kid, [mum.id])
    assert await family.tell_week(db, SUNDAY) == 0  # nothing happened: nothing is said, least of all that
    await db.execute(StudyWatcher.__table__.update().values(told_week=None))
    _s, rows = await learned(db, kid, n=1)
    rows[0].mastered_at = rows[0].last_seen_at = SUNDAY - timedelta(days=2)
    await db.commit()
    assert await family.tell_week(db, SUNDAY - timedelta(days=1)) == 0  # not on a Saturday
    assert await family.tell_week(db, SUNDAY) == 1 and await family.tell_week(db, SUNDAY + timedelta(minutes=30)) == 0
    assert sent[0]["user_id"] == mum.id and rows[0].title in sent[0]["body"]


# ------------------------------------------------------------- from a chat


def ctx(db, u, turn=None):
    from app.chat.tools.base import ToolContext, TurnState

    t = TurnState()
    t.update(turn or {})
    return ToolContext(db=db, user=u, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn=t)


@pytest.fixture
def tool(monkeypatch):
    from app.chat.tools.study import MyStudyTool

    started = []
    monkeypatch.setattr(service, "start_build", lambda sid: started.append(sid))
    t = MyStudyTool()
    t.started = started
    return t


async def test_teach_me_this(db, model, tool):  # noqa: F811
    from app.chat.tools.base import HoldForApproval
    from app.study.models import StudySubject

    u = await mk_user(db, "ann")
    c = ctx(db, u)
    out = await tool.run(c, {"do": "teach", "subject": "How tides work", "about": "We talked about the moon pulling the sea."})
    s = await db.get(StudySubject, tool.started[0])
    assert s.title == "How tides work" and "moon" in json.dumps(s.attached) and out.meta["url"] == f"/study/{s.id}/continue"
    await tool.run(c, {"do": "teach", "subject": "how tides work"})
    assert len(tool.started) == 1  # not twice
    with pytest.raises(HoldForApproval):  # a page can't start one by itself
        await tool.run(ctx(db, u, {"untrusted": True}), {"do": "teach", "subject": "Volcanoes"})


async def test_quiz_me(db, model, tool):  # noqa: F811
    from app.chat.tools.base import HoldForApproval, ToolError
    from app.study.models import StudyStep

    u, other = await mk_user(db, "ann"), await mk_user(db, "ben")
    with pytest.raises(ToolError, match="learned anything"):
        await tool.run(ctx(db, u), {"do": "quiz"})
    s, rows = await learned(db, u, "Spanish food", n=3)
    with pytest.raises(ToolError, match="Spanish food"):
        await tool.run(ctx(db, u), {"do": "quiz", "subject": "piano"})
    c = ctx(db, u)
    out = await tool.run(c, {"do": "quiz", "subject": "spanish"})  # nothing is due yet: asked for is reason enough
    assert c.turn["untrusted"] and "<untrusted_content>" in out.content
    qid, asked, seen = out.content.split("id ")[1][:36], 0, set()
    with pytest.raises(ToolError):
        await tool.run(ctx(db, other), {"do": "answer", "question_id": qid, "answer": "a"})
    with pytest.raises(HoldForApproval):
        await tool.run(ctx(db, u, {"untrusted": True}), {"do": "answer", "question_id": qid, "answer": "a"})
    while asked < 10:
        st = await db.get(StudyStep, uuid.UUID(qid), populate_existing=True)
        assert st.kind in service.IN_WORDS
        right = service.right_answer(st.kind, st.payload)
        assert st.kind == "mcq" or st.kind == "predict" or right not in out.content.split("The next question")[-1]
        out = await tool.run(ctx(db, u), {"do": "answer", "question_id": qid, "answer": right})
        asked += 1
        seen.add(st.concept_id)
        if "last question" in out.content:
            break
        qid = out.content.split("id ")[-1][:36] if out.content.startswith("Not yet") else out.content.split("question, id ")[-1][:36]
    assert len(seen) == 3 and "last question" in out.content


async def test_a_wrong_answer_in_a_chat_gets_another_go(db, model, tool):  # noqa: F811
    from app.study import packs, steps
    from app.study.models import StudyStep

    u = await mk_user(db, "ann")
    _s, rows = await learned(db, u, n=1)
    payload = steps.build("number", {"question": "What is 1/2 + 1/4?", "answer": "3/4", "calc": "1/2+1/4", "explain": "Two quarters and one."})
    rows[0].pack = {"v": packs.VERSION, "items": [packs._item("number", "check", payload)], "left_out": []}
    await db.commit()
    out = await tool.run(ctx(db, u), {"do": "quiz"})
    qid = out.content.split("id ")[1][:36]
    assert "3/4" not in out.content
    out = await tool.run(ctx(db, u), {"do": "answer", "question_id": qid, "answer": "2/6"})
    assert out.content.startswith("Not yet") and "3/4" not in out.content and qid in out.content
    out = await tool.run(ctx(db, u), {"do": "answer", "question_id": qid, "answer": "0.75"})
    assert out.content.startswith("Right.") and (await db.get(StudyStep, uuid.UUID(qid), populate_existing=True)).status == "answered"


async def test_what_am_i_forgetting(db, model, tool):  # noqa: F811
    u = await mk_user(db, "ann")
    assert "Nothing" in (await tool.run(ctx(db, u), {"do": "forgetting"})).content
    _s, rows = await learned(db, u)
    rows[0].due_at = base.now() - timedelta(hours=2)
    await db.commit()
    got = (await tool.run(ctx(db, u), {"do": "forgetting"})).content
    assert rows[0].title in got.split("\n")[0]
    assert "2 of" in (await tool.run(ctx(db, u), {"do": "list"})).content


async def test_what_the_ask_panel_is_told(db, model):  # noqa: F811
    from app.looking import look

    u, other = await mk_user(db, "ann"), await mk_user(db, "ben")
    s, _rows = await learned(db, u)
    ref = {"app": "study", "kind": "study", "id": str(s.id)}
    got = await look(db, u, ref)
    assert "Fractions" in got.says and got.tools == ("my_study",)
    assert "Fractions" not in (await look(db, other, ref)).says
    s.shared_from = "Ben"
    await db.commit()
    assert "Fractions" not in (await look(db, u, ref)).says
