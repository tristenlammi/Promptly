"""Study: marking and writing steps in the background.

* An answer is saved before it is marked; the page can go away, ask again,
  or lose a reply, and the server can restart, without losing it.
* The next step is written ahead when it is settled, used only if it is
  still what the course wants, and never written twice.
"""
from __future__ import annotations

import asyncio
import uuid

import pytest
from sqlalchemy import select

from tests import study_kit as kit
from tests.test_study_api import API, H, client, lesson, make_step, mk_user, model, nxt, ready  # noqa: F401


class Gate:
    """Holds the model's answers to some tasks until it is opened."""

    def __init__(self, model, monkeypatch, *tasks):
        from app.study import ai

        self.open, self.reached = asyncio.Event(), asyncio.Event()

        async def call(t, task, **kw):
            if task in tasks:
                self.reached.set()
                await self.open.wait()
            return await model(t, task, **kw)

        monkeypatch.setattr(ai, "raw_call", call)


@pytest.fixture
def quick(monkeypatch):
    from app.study import service

    monkeypatch.setattr(service, "POLL_WAIT", 0.2)


async def settle():
    """Every background job done."""
    from app.study import course, service, writing

    for _ in range(3):  # one may start another
        tasks = [*service._marking_jobs.values(), *(w.task for w in service._ahead.values()), *(j.task for j in writing._jobs.values()), *course._more_jobs.values()]
        if tasks:
            await asyncio.wait(tasks, timeout=20)


async def answered(client, u, step_id, text="GOOD", **q):  # noqa: F811
    return await client.post(f"{API}/steps/{step_id}/answer", params=q, json={"answer": {"text": text}, "confidence": 2}, headers=H(u))


async def test_a_slow_marking_answers_at_once_and_is_fetched_later(client, db, model, monkeypatch, quick):  # noqa: F811
    u, other = await mk_user(db, "ana"), await mk_user(db, "ben")
    sid = await ready(client, db, u)
    step_id = await make_step(db, sid, "explain_back")
    gate = Gate(model, monkeypatch, "grade")

    r = await answered(client, u, step_id, "GOOD one", poll=1)
    assert r.status_code == 200, r.text
    step = r.json()["step"]
    assert step["status"] == "pending" and step["marking"]["state"] == "marking" and step["grade"] is None and step["reveal"] is None
    assert step["answer"] == {"text": "GOOD one"} and r.json()["changes"] == []
    # Sending it again, a different one included, doesn't start again or replace it.
    again = (await answered(client, u, step_id, "poor", poll=1)).json()["step"]
    assert again["answer"] == {"text": "GOOD one"}
    assert (await client.post(f"{API}/steps/{step_id}/hint", headers=H(u))).json()["detail"]["code"] == "marking"
    assert (await client.get(f"{API}/steps/{step_id}/marking", headers=H(other))).status_code == 404
    waiting = (await client.get(f"{API}/steps/{step_id}/marking", headers=H(u))).json()["step"]
    assert waiting["marking"]["state"] == "marking"

    gate.open.set()
    await settle()
    out = (await client.get(f"{API}/steps/{step_id}/marking", headers=H(u))).json()
    assert out["step"]["status"] == "answered" and out["step"]["marking"] is None and out["step"]["unseen"] is True
    assert out["step"]["grade"]["outcome"] == "correct" and [c["type"] for c in out["changes"]] == ["mastery"]
    assert model.tasks().count("grade") == 1
    # Fetching it again says the same; going on to the next step is having seen it.
    assert (await client.get(f"{API}/steps/{step_id}/marking", headers=H(u))).json()["changes"] == out["changes"]
    await nxt(client, u, step["session_id"])
    se = (await client.get(f"{API}/sessions/{step['session_id']}", headers=H(u))).json()["session"]
    assert se["steps"][0]["unseen"] is False


async def test_a_marking_that_fails_keeps_the_answer_and_can_be_tried_again(client, db, model):  # noqa: F811
    u = await mk_user(db, "ana")
    sid = await ready(client, db, u)
    step_id = await make_step(db, sid, "explain_back")
    model.garbage["grade"] = 3
    r = await answered(client, u, step_id)
    assert r.status_code == 503 and r.json()["detail"]["code"] == "model_failed"
    assert (await client.get(f"{API}/steps/{step_id}/marking", headers=H(u))).status_code == 503
    se = (await db.execute(select(kit_step().session_id).where(kit_step().id == uuid.UUID(step_id)))).scalar_one()
    step = (await nxt(client, u, se))["step"]
    assert step["id"] == step_id and step["marking"]["state"] == "failed" and "Try again" in step["marking"]["message"]
    assert step["answer"] == {"text": "GOOD"}
    assert (await answered(client, u, step_id)).json()["step"]["grade"]["outcome"] == "correct"


def kit_step():
    from app.study.models import StudyStep

    return StudyStep


async def test_marking_is_picked_up_after_a_restart(client, db, model):  # noqa: F811
    from app.study import service

    u = await mk_user(db, "ana")
    sid = await ready(client, db, u)
    one, two = await make_step(db, sid, "explain_back"), await make_step(db, sid, "scenario")
    for i, step_id in enumerate((one, two)):
        st = await db.get(kit_step(), uuid.UUID(step_id))
        if i == 0:  # saved, and stopped before anything was graded
            st.marking = {"state": "marking", "answer": {"text": "GOOD"}, "confidence": 2}
        else:  # graded, and stopped while looking for a gap
            st.status, st.answer, st.grade = "answered", {"text": "x"}, {"outcome": "wrong", "feedback_md": "", "detail": {}}
            st.marking = {"state": "marking", "changes": [{"type": "mastery", "concept_id": str(st.concept_id), "before": 0.0, "after": 0.0}]}
    await db.commit()
    assert await service.resume_marking() >= 2
    out = (await client.get(f"{API}/steps/{one}/marking", headers=H(u))).json()
    assert out["step"]["grade"]["outcome"] == "correct" and out["step"]["confidence"] == 2
    out = (await client.get(f"{API}/steps/{two}/marking", headers=H(u))).json()
    assert out["step"]["status"] == "answered" and out["step"]["marking"] is None and len(out["changes"]) == 1


async def test_finishing_the_lesson_while_an_answer_is_marked_still_counts_it(client, db, model, monkeypatch, quick):  # noqa: F811
    u = await mk_user(db, "ana")
    sid = await ready(client, db, u)
    step_id = await make_step(db, sid, "explain_back")
    gate = Gate(model, monkeypatch, "grade")
    se = (await answered(client, u, step_id, poll=1)).json()["step"]["session_id"]
    done = (await client.post(f"{API}/sessions/{se}/end", headers=H(u))).json()["session"]
    assert done["status"] == "done" and done["summary"]["graded"] == 0
    gate.open.set()
    await settle()
    s = (await client.get(f"{API}/sessions/{se}", headers=H(u))).json()["session"]
    assert s["summary"]["graded"] == 1 and s["summary"]["correct"] == 1 and s["steps"][0]["status"] == "answered"


async def unwritten(db, sid, only=None):
    """The course with no lessons written yet."""
    from app.study.models import StudyConcept

    rows = (await db.execute(select(StudyConcept).where(StudyConcept.subject_id == uuid.UUID(sid)).order_by(StudyConcept.position).execution_options(populate_existing=True))).scalars().all()
    for c in rows:
        c.pack = None
    await db.commit()
    return rows


async def test_a_slow_lesson_says_it_is_still_coming(client, db, model, monkeypatch, quick):  # noqa: F811
    u = await mk_user(db, "ana")
    sid = await ready(client, db, u)
    await unwritten(db, sid)
    se = await lesson(client, u, sid)
    n = model.tasks().count("pack")
    gate = Gate(model, monkeypatch, "pack")
    for _ in range(2):
        r = (await client.post(f"{API}/sessions/{se}/next", params={"poll": 1}, headers=H(u))).json()
        assert r["preparing"] is True and r["done"] is False and r["step"] is None
    gate.open.set()
    await settle()
    r = (await client.post(f"{API}/sessions/{se}/next", params={"poll": 1}, headers=H(u))).json()
    assert r["preparing"] is False and r["step"]["use"] == "open" and model.tasks().count("pack") == n + 1


async def test_nobody_waits_for_ever(client, db, model, monkeypatch, quick):  # noqa: F811
    """A model that never answers: a simple lesson after a while, the real one once it is there."""
    from datetime import timedelta

    from app.study import writing

    u = await mk_user(db, "ana")
    sid = await ready(client, db, u)
    await unwritten(db, sid)
    monkeypatch.setattr(writing, "PATIENCE", timedelta(seconds=0.1))
    se = await lesson(client, u, sid)
    gate = Gate(model, monkeypatch, "pack")
    step = None
    for _ in range(3):
        step = step or (await client.post(f"{API}/sessions/{se}/next", params={"poll": 1}, headers=H(u))).json()["step"]
    assert step["plain"] is True and step["kind"] == "explain"
    gate.open.set()
    await settle()
    await client.post(f"{API}/steps/{step['id']}/answer", json={}, headers=H(u))
    assert (await nxt(client, u, se))["step"]["plain"] is False


async def test_the_next_ideas_lesson_is_written_while_this_one_is_learned(client, db, model):  # noqa: F811
    from app.study import service
    from app.study.models import StudyConcept

    u = await mk_user(db, "ana")
    sid = await ready(client, db, u)
    se = await lesson(client, u, sid)
    step = (await nxt(client, u, se))["step"]
    before = model.tasks()
    for _ in range(2):  # looking ahead twice writes it once
        await service.prepare_ahead(uuid.UUID(se), u.id)
        await settle()
    assert [t for t in model.tasks()[len(before):] if t == "pack"] == ["pack"]
    rows = (await db.execute(select(StudyConcept).where(StudyConcept.subject_id == uuid.UUID(sid)).order_by(StudyConcept.position).execution_options(populate_existing=True))).scalars().all()
    assert [bool(c.pack) for c in rows[:3]] == [True, True, False]
    # Looking ahead changed nothing on screen.
    assert (await nxt(client, u, se))["step"]["id"] == step["id"]


async def test_the_next_chapter_is_planned_before_it_is_needed(client, db, model):  # noqa: F811
    from app.study import base, service

    u = await mk_user(db, "ana")
    sid = await ready(client, db, u)
    rows = await base.concepts_of(db, uuid.UUID(sid))
    for c in rows[:-1]:
        c.state, c.mastery, c.evidence_count, c.production_ok = "mastered", 0.9, 3, 1
    await db.commit()
    se = await lesson(client, u, sid)
    await nxt(client, u, se)
    await service.prepare_ahead(uuid.UUID(se), u.id)
    await settle()
    s = (await client.get(f"{API}/subjects/{sid}", headers=H(u))).json()
    assert [len(x["concepts"]) for x in s["units"]] == [3, 3] and model.tasks().count("more") == 1


async def test_a_failure_nobody_waited_for_is_tried_again_quietly(client, db, model):  # noqa: F811
    from app.study import service

    u = await mk_user(db, "ana")
    sid = await ready(client, db, u)
    rows = await unwritten(db, sid)
    se = await lesson(client, u, sid)
    model.garbage["pack"] = 3  # rubbish until it has given up
    step = (await nxt(client, u, se))["step"]
    assert step is not None and rows
    await service.prepare_ahead(uuid.UUID(se), u.id)
    await settle()
    await client.post(f"{API}/steps/{step['id']}/answer", json={}, headers=H(u))
    assert (await nxt(client, u, se))["step"]


async def test_ending_a_lesson_while_it_is_being_written(client, db, model, monkeypatch):  # noqa: F811
    u = await mk_user(db, "ana")
    sid = await ready(client, db, u)
    await unwritten(db, sid)
    se = await lesson(client, u, sid)
    gate = Gate(model, monkeypatch, "pack")
    asking = asyncio.create_task(client.post(f"{API}/sessions/{se}/next", headers=H(u)))
    await asyncio.wait_for(gate.reached.wait(), 10)
    await client.post(f"{API}/sessions/{se}/end", headers=H(u))
    gate.open.set()
    r = await asyncio.wait_for(asking, 10)
    assert r.status_code == 200 and r.json()["done"] is True


async def test_a_written_answer_nobody_could_mark_can_be_compared(client, db, model):  # noqa: F811
    u = await mk_user(db, "ana")
    sid = await ready(client, db, u)
    step_id = await make_step(db, sid, "explain_back")
    model.down.add("grade")
    assert (await answered(client, u, step_id, "The moon pulls")).status_code == 503
    se = str((await db.get(kit_step(), uuid.UUID(step_id))).session_id)
    step = (await nxt(client, u, se))["step"]
    assert step["self_check"]["points"] and step["self_check"]["model_answer_md"]
    out = (await client.post(f"{API}/steps/{step_id}/self", json={"went": "easy"}, headers=H(u))).json()
    assert out["step"]["status"] == "answered" and out["step"]["grade"]["outcome"] == "correct" and out["concept"]["mastery"] > 0
