"""Simulated learners: the course really does change with the learner.

The same six-concept subject, the same scripted model, three learners:

* a **strong** one gets through in few steps, of many different kinds;
* a **weak** one, who misses twice on every concept, is given more
  explanation and more practice, and still finishes;
* one with a **fixed wrong idea** on one concept gets a new concept added to
  the map for it, has to learn that first, and is told why.

No answer the model gives decides any of that: the fake model only writes
steps and grades by a keyword; the rules do the rest.
"""
from __future__ import annotations

import pytest

from tests import study_kit as kit


@pytest.fixture
def model(monkeypatch):
    return kit.install(monkeypatch)


async def concepts(db, subject):
    from app.study import service

    rows = await service.concepts_of(db, subject.id)
    for r in rows:
        await db.refresh(r)
    return rows


async def test_strong_learner_is_quick(db, user, model):
    s = await kit.make_subject(db, user)
    out = await kit.run_course(db, user, s, kit.strong)
    assert out["complete"]
    rows = await concepts(db, s)
    assert all(c.state == "mastered" and c.mastery >= 0.7 for c in rows)
    teaching = [k for k in out["kinds"] if k[2] not in ("recall", "capstone")]
    assert len(teaching) <= 4 * len(rows)  # something to try, the explanation, one or two checks
    assert [k[1] for k in out["kinds"] if k[2] == "capstone"] == ["capstone"] * 3  # each unit's task, then the final one
    assert not [c for c in out["changes"] if c["type"] == "gap_added"]
    assert any(k[2] == "recall" for k in out["kinds"])  # earlier ideas came back
    # One small lesson written per idea; nothing else was asked of the model for a step.
    assert model.tasks().count("pack") == len(rows) and "spares" not in model.tasks() and "again" not in model.tasks()


@pytest.mark.parametrize("nature", ["fact", "process", "principle", "skill", "language", "physical"])
async def test_everyone_gets_the_good_steps(db, user, monkeypatch, nature):
    """The review found somebody who does well only ever saw three kinds of step."""
    kit.install(monkeypatch, kit.FakeModel(nature=nature))
    s = await kit.make_subject(db, user)
    out = await kit.run_course(db, user, s, kit.strong)
    three = [k for k in out["kinds"] if k[0] in ("Concept 1", "Concept 2", "Concept 3")]
    assert len({k[1] for k in three}) >= (5 if nature in ("language", "physical") else 6)
    # Never told before they have tried.
    for title in {k[0] for k in out["kinds"]}:
        mine = [k[1] for k in out["kinds"] if k[0] == title and k[2] == ""]
        assert "explain" in mine and mine.index("explain") == 1


async def test_weak_learner_gets_more_and_still_finishes(db, user, model):
    strong_s = await kit.make_subject(db, user)
    strong_run = await kit.run_course(db, user, strong_s, kit.strong)

    s = await kit.make_subject(db, user)
    out = await kit.run_course(db, user, s, kit.weak)
    assert out["complete"]
    assert out["steps"] > 1.4 * strong_run["steps"]
    from app.study.models import StudyStep
    from sqlalchemy import select

    c1 = (await concepts(db, s))[0]
    told = (await db.execute(select(StudyStep).where(StudyStep.concept_id == c1.id, StudyStep.kind == "explain").order_by(StudyStep.created_at))).scalars().all()
    assert len(told) >= 2  # told again after a miss, each time another way
    assert len({x.payload["public"]["body_md"] for x in told}) == len(told)


async def test_a_fixed_wrong_idea_adds_a_concept_for_the_gap(db, user, model):
    def learner(step, concept, n):
        if concept.title == "Concept 3" and n == 2:
            return "misc", 3  # sure, and wrong in the telling way
        return "good", 3

    s = await kit.make_subject(db, user)
    out = await kit.run_course(db, user, s, learner)
    assert out["complete"]
    added = [c for c in out["changes"] if c["type"] == "gap_added"]
    assert len(added) == 1 and added[0]["reason"]

    rows = await concepts(db, s)
    by_title = {c.title: c for c in rows}
    gap = next(c for c in rows if c.origin == "gap")
    target = by_title["Concept 3"]
    assert gap.gap_for == target.id and gap.reason == added[0]["reason"]
    assert str(gap.id) in target.prereqs
    assert by_title["Concept 2"].position < gap.position < target.position
    assert gap.unit_id == target.unit_id
    assert len(rows) == 7 and model.tasks().count("gap") == 1

    # The gap was taught before the course went back to the concept it was for.
    order = [k[0] for k in out["kinds"] if k[2] == ""]
    first_gap = order.index(gap.title)
    last_gap = len(order) - 1 - order[::-1].index(gap.title)
    c3 = [i for i, t in enumerate(order) if t == "Concept 3"]
    assert c3[0] < first_gap and all(i < first_gap or i > last_gap for i in c3) and c3[-1] > last_gap
    assert gap.state == "mastered" and target.state == "mastered"

    # The wrong idea was recorded against the concept, and cleared once learned.
    from app.study.models import StudyMisconception
    from sqlalchemy import select

    m = (await db.execute(select(StudyMisconception).where(StudyMisconception.concept_id == target.id))).scalars().all()
    assert len(m) == 1 and m[0].label == kit.MISC and m[0].resolved


async def test_gaps_are_capped_per_concept(db, user, model):
    """Someone who never gets Concept 1 gets its two gap concepts, no more."""
    def learner(step, concept, n):
        return ("bad", 2) if concept.title == "Concept 1" else ("good", 3)

    s = await kit.make_subject(db, user)
    out = await kit.run_course(db, user, s, learner, max_steps=60)
    assert not out["complete"]
    rows = await concepts(db, s)
    from app.study import rules

    assert len([c for c in rows if c.origin == "gap"]) == rules.MAX_GAPS_PER_CONCEPT
    assert out["sessions"] > 1  # parked, the lesson ended, they came back


async def test_a_gap_that_is_already_on_the_map_is_not_added(db, user, model):
    model.gap_title = "concept 2"  # the model proposes something that is there already

    def learner(step, concept, n):
        return ("misc", 3) if concept.title == "Concept 3" and n == 2 else ("good", 3)

    s = await kit.make_subject(db, user)
    out = await kit.run_course(db, user, s, learner)
    assert out["complete"] and not [c for c in out["changes"] if c["type"] == "gap_added"]
    assert len(await concepts(db, s)) == 6


async def test_test_out_masters_a_concept_in_one_step(db, user, model):
    from app.study import rules, service

    s = await kit.make_subject(db, user)
    rows = await concepts(db, s)
    se = await service.start_lesson(db, user, s, concept_id=rows[0].id, test_out=True)
    st = await service.next_step(db, user, se, s)
    assert st.role == "test_out" and st.kind in rules.PRODUCTION
    res = await kit.answer(db, user, st, "good", 3)
    assert {"type": "mastered", "concept_id": str(rows[0].id), "title": "Concept 1", "by": "test_out"} in res["changes"]

    # Failing a test-out costs nothing but teaches from there.
    se = await service.start_lesson(db, user, s, concept_id=rows[1].id, test_out=True)
    st = await service.next_step(db, user, se, s)
    await kit.answer(db, user, st, "bad", 2)
    nxt = await service.next_step(db, user, se, s)
    assert nxt.concept_id == rows[1].id and nxt.role == ""
