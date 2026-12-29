"""Study's rules and step kinds, on their own (no database, no model).

* Mastery: what one answer does, the gate, hints, confidence, test-out,
  and a recall that slips.
* What is taught next: prerequisites, staying on a concept, gaps first,
  what the small lesson gives after what just happened.
* Gaps: when one is called for, and the caps.
* Time: what fits in five minutes, and when to stop.
* Step kinds: every kind builds from a valid raw step, hides its answer,
  and the ones with a right answer grade it here.
"""
from __future__ import annotations

from dataclasses import replace

import pytest

from app.study import rules, steps
from app.study.rules import ConceptState as C
from app.study.rules import Evidence as E
from app.study.rules import Item as I
from tests.study_kit import answer_for, raw_step


def ev(kind, outcome="correct", **kw):
    return E(kind=kind, outcome=outcome, **kw)


# ------------------------------------------------------------------ mastery


def test_an_explanation_is_not_evidence():
    c = rules.apply_evidence(C("a", 1), ev("explain"))
    assert (c.mastery, c.evidence_count, c.state) == (0.0, 0, "learning")


def test_two_right_answers_one_in_their_own_words_pass_the_gate():
    c = C("a", 1)
    rules.apply_evidence(c, ev("mcq"))
    assert c.mastery == 0.42 and c.state == "learning"
    rules.apply_evidence(c, ev("explain_back"))
    assert c.mastery >= rules.GATE and c.state == "mastered"


def test_recognition_alone_never_masters():
    c = C("a", 1)
    for _ in range(8):
        rules.apply_evidence(c, ev("mcq"))
    assert c.mastery > 0.9 and c.state == "learning" and not rules.passes_gate(c)


def test_wrong_answers_pull_mastery_down_and_keep_it_from_the_gate():
    c = C("a", 1, mastery=0.6)
    rules.apply_evidence(c, ev("explain_back", "wrong"))
    assert c.mastery == pytest.approx(0.36) and c.state == "learning"


def test_partial_counts_for_half():
    assert rules.update_mastery(0.0, ev("scenario", "partial")) == pytest.approx(0.3)


def test_hints_make_a_right_answer_worth_less():
    clean = rules.update_mastery(0.0, ev("explain_back"))
    one = rules.update_mastery(0.0, ev("explain_back", hints=1))
    two = rules.update_mastery(0.0, ev("explain_back", hints=2))
    assert clean > one > two > 0


def test_a_lucky_guess_counts_for_less_and_sure_but_wrong_costs_more():
    assert rules.update_mastery(0.0, ev("mcq", confidence=1)) < rules.update_mastery(0.0, ev("mcq", confidence=2))
    assert rules.update_mastery(0.5, ev("mcq", "wrong", confidence=3)) < rules.update_mastery(0.5, ev("mcq", "wrong", confidence=2))


def test_test_out_masters_on_one_clean_answer_only():
    assert rules.apply_evidence(C("a", 1), ev("scenario", test_out=True)).state == "mastered"
    assert rules.apply_evidence(C("a", 1), ev("scenario", "partial", test_out=True)).state == "learning"
    assert rules.apply_evidence(C("a", 1), ev("scenario", test_out=True, confidence=1)).state == "learning"


def test_one_slip_on_recall_keeps_it_mastered_two_send_it_back():
    c = C("a", 1, mastery=0.72, state="mastered", evidence_count=2, production_ok=1)
    rules.apply_evidence(c, ev("mcq", "wrong"))
    assert c.state == "mastered"
    rules.apply_evidence(c, ev("mcq", "wrong"))
    assert c.state == "learning" and c.production_ok == 0


# -------------------------------------------------------------- what's next


def chain():
    return [C("a", 1), C("b", 2, prereqs=("a",)), C("c", 3, prereqs=("b",)), C("d", 4)]


def test_only_concepts_whose_prerequisites_are_done_are_available():
    cs = chain()
    assert [c.id for c in rules.available(cs)] == ["a", "d"]
    cs[0].state = "known"
    assert [c.id for c in rules.available(cs)] == ["b", "d"]


def test_pick_stays_on_the_focus_then_started_then_course_order():
    cs = chain()
    assert rules.pick_concept(cs).id == "a"
    assert rules.pick_concept(cs, focus="d").id == "d"
    cs[3].state, cs[3].mastery = "learning", 0.2
    assert rules.pick_concept(cs).id == "d"  # started beats new
    assert rules.pick_concept(cs, parked=["d"]).id == "a"
    for c in cs:
        c.state = "mastered"
    assert rules.pick_concept(cs) is None


def test_a_ready_gap_concept_comes_first():
    cs = [C("a", 1, state="mastered"), C("g", 1.5, origin="gap"), C("b", 2, prereqs=("a", "g"), state="learning"), C("d", 4, state="learning")]
    assert rules.pick_concept(cs, focus="b").id == "g"


def test_recall_comes_every_few_graded_steps_and_picks_the_oldest():
    cs = [C("a", 1, state="mastered", last_seen=5), C("b", 2, state="known", last_seen=1), C("c", 3, state="learning")]
    assert rules.recall_due(3, 3, cs, "c") is None
    assert rules.recall_due(4, rules.RECALL_EVERY, cs, "c").id == "b"
    assert rules.recall_due(4, 4, [cs[2]], "c") is None


LESSON = [
    I("o", "predict", "open"), I("e", "explain", "explain"), I("w1", "explain", "way"), I("w2", "explain", "way"),
    I("c1", "mcq", "check"), I("c2", "mcq", "check"), I("c3", "number", "check"), I("c4", "explain_back", "check"), I("h", "scenario", "hard"),
]


def play(c, outcomes, items=LESSON, **kw):
    """The ids given one after the other, answered with ``outcomes``."""
    items, done, recent, out = list(items), [], [], []
    for outcome in outcomes:
        i = rules.next_item(items, c, done, recent, **kw)
        if i is None:
            break
        out.append(i.id)
        items = [replace(x, used=x.used or x.id == i.id) for x in items]
        if i.kind != "explain":
            rules.apply_evidence(c, ev(i.kind, outcome, before=i.use == "open"))
            recent.append(i.kind)
        done.append(rules.Done(i.kind, i.use, None if i.kind == "explain" else outcome))
    return out


def test_a_small_lesson_starts_with_trying_something():
    ids = play(C("a", 1), ["correct"] * 4)
    assert ids[:2] == ["o", "e"]  # tried first, told second
    assert ids[2] in ("c3", "c4")  # and then something they make themselves


def test_a_miss_is_followed_by_another_way_and_never_the_same_one():
    ids = play(C("a", 1), ["wrong"] * 8)
    assert ids[:2] == ["o", "e"] and ids[3] == "w1" and ids[5] == "w2"
    assert len(set(ids)) == len(ids)


def test_the_same_kind_of_question_never_comes_twice_in_a_row_when_there_is_another():
    ids = play(C("a", 1), ["partial"] * 9)
    kinds = [next(x.kind for x in LESSON if x.id == i) for i in ids]
    assert all(a != b for a, b in zip(kinds, kinds[1:]) if a != "explain")


def test_a_fast_learner_skips_the_telling_and_goes_to_the_hard_one():
    assert play(C("a", 1), ["correct"] * 2, pace=1)[1] == "h"
    assert play(C("a", 1), ["wrong"] * 2, pace=1)[1] == "e"  # unless the first try missed


def test_a_child_is_never_asked_to_write_when_there_is_another_way():
    ids = play(C("a", 1), ["correct"] * 5, child=True)
    assert "c4" not in ids


def test_what_is_already_known_is_asked_not_told():
    c = C("a", 1, mastery=rules.COMPRESS_AT, evidence_count=1)
    first = rules.next_item(LESSON, c, [])
    assert first.kind in rules.PRODUCTION
    assert rules.apply_evidence(c, ev(first.kind)).state == "mastered"


def test_a_miss_before_anything_was_explained_is_no_evidence():
    c = rules.apply_evidence(C("a", 1), ev("predict", "wrong", before=True, confidence=3))
    assert (c.mastery, c.evidence_count, c.state) == (0.0, 0, "learning")
    assert rules.apply_evidence(c, ev("predict", before=True)).mastery > 0


def test_asking_for_another_way_or_a_harder_one_is_answered_at_once():
    c = C("a", 1, state="learning")
    done = [rules.Done("predict", "open", "correct"), rules.Done("explain", "explain")]
    left = [replace(x, used=x.id in ("o", "e")) for x in LESSON]
    assert rules.next_item(left, c, done, want="way").id == "w1" and rules.next_item(left, c, done, want="hard").id == "h"


def test_showing_you_know_it_gets_one_question_you_have_to_work_for():
    assert rules.test_out_item(LESSON).id == "h"
    assert rules.test_out_item([I("a", "mcq", "check"), I("b", "number", "check"), I("h", "mcq", "hard")]).id == "b"
    assert rules.test_out_item([]) is None


def test_reviews_ask_something_new_and_never_something_for_the_hands():
    used = [replace(x, used=x.id == "c1") for x in LESSON]
    assert rules.review_item(used, "mcq").kind != "mcq"
    assert rules.review_item([I("a", "do_it", "check")], None) is None
    assert rules.review_item([replace(x, used=True) for x in LESSON], "mcq") is not None  # rather an old one than none
    assert rules.review_item(LESSON, None, child=True).kind not in rules.WRITING


def test_something_for_the_hands_takes_three_goes():
    c = C("a", 1, nature="physical")
    for _ in range(2):
        rules.apply_evidence(c, ev("do_it"))
    assert c.state == "learning"
    for _ in range(2):
        rules.apply_evidence(c, ev("do_it"))
    assert c.state == "mastered"


def test_time_decides_how_long_a_lesson_is():
    assert rules.reviews_that_fit(5, 0) == 0 and rules.reviews_that_fit(5, 1) == 1
    assert rules.reviews_that_fit(5, 40) == 3 and rules.reviews_that_fit(20, 40) == 12
    assert not rules.time_is_up(5, 290, almost=False) and rules.time_is_up(5, 300, almost=False)
    assert not rules.time_is_up(5, 330, almost=True) and rules.time_is_up(5, 380, almost=True)
    assert rules.minutes_left(5, 0) == 5 and rules.minutes_left(5, 290) == 1 and rules.minutes_left(5, 400) == 0
    # A page left open over lunch isn't an hour of lesson.
    assert rules.seconds_of("mcq", 3600) < 70 and rules.seconds_of("mcq", 1) >= 10


def test_parking():
    assert not rules.should_park(rules.PARK_AFTER - 1) and rules.should_park(rules.PARK_AFTER)


# --------------------------------------------------------------------- gaps


def test_when_a_gap_is_called_for():
    w = rules.wants_gap
    assert not w(outcome="correct", confidence=3, misconception_seen=5, wrong_on_concept=9)
    assert not w(outcome="wrong", confidence=2, misconception_seen=1, wrong_on_concept=1)
    assert w(outcome="wrong", confidence=2, misconception_seen=2, wrong_on_concept=2)
    assert w(outcome="wrong", confidence=3, misconception_seen=1, wrong_on_concept=1)  # sure, and wrong the same way
    assert not w(outcome="partial", confidence=3, misconception_seen=1, wrong_on_concept=1)
    assert w(outcome="partial", confidence=None, misconception_seen=0, wrong_on_concept=3)


def test_gap_caps_and_duplicates():
    ok = dict(existing_titles=["Tides", "The Moon's pull"], gaps_for_concept=0, gaps_in_subject=0, target_is_gap=False)
    assert rules.gap_allowed(title="Gravity basics", **ok).ok
    assert not rules.gap_allowed(title="the moon's PULL!", **ok).ok
    assert not rules.gap_allowed(title="", **ok).ok
    assert not rules.gap_allowed(title="Gravity", **{**ok, "gaps_for_concept": rules.MAX_GAPS_PER_CONCEPT}).ok
    assert not rules.gap_allowed(title="Gravity", **{**ok, "gaps_in_subject": rules.MAX_GAPS_PER_SUBJECT}).ok
    assert not rules.gap_allowed(title="Gravity", **{**ok, "target_is_gap": True}).ok


# --------------------------------------------------------------- step kinds


def _raw(kind):
    from tests.study_kit import raw_explore

    return raw_explore("plot") if kind == "explore" else raw_step(kind)


def _suits(kind):
    """What the concept must suit for this kind to be allowed at all."""
    return {"explore": {"tool": "plot"}, "write_code": {"tool": "code", "lang": "javascript"}}.get(kind, {})


@pytest.mark.parametrize("kind", rules.KINDS)
def test_every_kind_builds_and_keeps_its_answer_out_of_the_public_part(kind):
    payload = steps.build(kind, _raw(kind), valid_sources={1}, seed=7, **_suits(kind))
    pub = payload["public"]
    text = str(pub)
    for secret in ("correct", "error_id", "rubric", "model_answer", "misconception", "hints", "pairs", "'order'"):
        assert secret not in text, (kind, secret)
    if kind not in ("explain", "do_it", "teach_student"):
        assert payload["key"]["hints"]
        assert "hints" not in steps.reveal_view(kind, payload)


@pytest.mark.parametrize("kind", steps.LOCAL)
def test_kinds_with_a_right_answer_are_graded_here(kind):
    class S:
        pass

    st = S()
    st.kind, st.payload = kind, steps.build(kind, _raw(kind), seed=3, **_suits(kind))
    good = steps.grade_local(kind, st.payload, steps.check_answer(kind, st.payload, answer_for(st, "good")))
    bad = steps.grade_local(kind, st.payload, steps.check_answer(kind, st.payload, answer_for(st, "bad")))
    assert good["outcome"] == "correct" and bad["outcome"] in ("wrong", "partial")
    if kind == "do_it":
        return  # nothing to not know: they say how it went
    dunno = steps.grade_local(kind, st.payload, steps.check_answer(kind, st.payload, {"dont_know": True}))
    assert dunno["outcome"] == "wrong"


def test_a_wrong_option_names_its_misconception():
    class S:
        kind = "mcq"
        payload = steps.build("mcq", raw_step("mcq"), seed=1)

    g = steps.grade_local("mcq", S.payload, answer_for(S, "misc"))
    assert g["outcome"] == "wrong" and g["misconception"]
    assert steps.grade_local("mcq", S.payload, answer_for(S, "bad"))["misconception"] is None


def test_order_and_match_give_partial_credit():
    p = steps.build("order_steps", raw_step("order_steps"), seed=1)
    o = p["key"]["order"]
    assert steps.grade_local("order_steps", p, {"order": [o[1], o[0], o[2], o[3]]})["outcome"] == "partial"
    m = steps.build("match_pairs", raw_step("match_pairs"), seed=1)
    pairs = dict(m["key"]["pairs"])
    a, b = list(pairs)[:2]
    pairs[a], pairs[b] = pairs[b], pairs[a]
    assert steps.grade_local("match_pairs", m, {"pairs": pairs})["outcome"] == "partial"


@pytest.mark.parametrize(
    "kind,raw",
    [
        ("mcq", {"question": "Q?", "options": [{"text": "a"}, {"text": "b"}], "correct": 0}),  # too few options
        ("mcq", {"question": "Q?", "options": [{"text": "a"}, {"text": "b"}, {"text": "c"}], "correct": 7}),
        ("mcq", {"question": "Q?", "options": [{"text": "a"}, {"text": "A"}, {"text": "c"}], "correct": 0}),
        ("mcq", {"options": [{"text": "a"}, {"text": "b"}, {"text": "c"}], "correct": 0}),
        ("order_steps", {"prompt": "p", "steps": ["a", "b"]}),
        ("spot_error", {"intro": "i", "lines": ["a", "b", "c"], "error": "2", "explain": "e"}),
        ("worked_example", {"problem": "p", "steps": [{"text": "a"}, {"text": "b"}]}),  # nothing to fill in
        ("explain_back", {"prompt": "p", "rubric": ["only one"], "model_answer": "m"}),
        ("teach_student", {"opening": "o", "rubric": ["a", "b"], "model_answer": "m"}),  # no misconception
        ("explain", {"title": "t"}),
        ("mcq", "not an object"),
    ],
)
def test_a_step_that_cannot_be_used_is_refused(kind, raw):
    with pytest.raises(steps.StepInvalid):
        steps.build(kind, raw)


@pytest.mark.parametrize(
    "kind,answer",
    [
        ("mcq", {"option_id": "nope"}),
        ("mcq", "o1"),
        ("order_steps", {"order": ["s1"]}),
        ("match_pairs", {"pairs": {"l1": "r1"}}),
        ("spot_error", {}),
        ("worked_example", {"blanks": {}}),
        ("explain_back", {"text": " "}),
    ],
)
def test_an_answer_in_the_wrong_shape_is_refused(kind, answer):
    payload = steps.build(kind, raw_step(kind), seed=1)
    with pytest.raises(steps.AnswerInvalid):
        steps.check_answer(kind, payload, answer)


def test_diagrams_are_data_and_bad_ones_are_dropped():
    d = steps.clean_diagram({"type": "cycle", "title": "Water", "nodes": ["Sea", "Cloud", "Rain"]})
    assert [n["id"] for n in d["nodes"]] == ["n1", "n2", "n3"] and len(d["edges"]) == 3
    assert steps.clean_diagram({"type": "tree", "nodes": [{"id": "a", "label": "A", "parent": None}, {"id": "b", "label": "B", "parent": "a"}]})
    assert steps.clean_diagram({"type": "tree", "nodes": [{"id": "a", "label": "A", "parent": "zz"}, {"id": "b", "label": "B", "parent": "a"}]}) is None
    assert steps.clean_diagram({"type": "bars", "unit": "m", "bars": [{"label": "a", "value": 1}, {"label": "b", "value": 2.5}]})
    assert steps.clean_diagram({"type": "bars", "bars": [{"label": "a", "value": "big"}, {"label": "b", "value": 2}]}) is None
    assert steps.clean_diagram({"type": "compare", "columns": ["A", "B"], "rows": [{"label": "x", "cells": ["1", "2"]}]})
    assert steps.clean_diagram({"type": "timeline", "items": [{"label": "a", "when": "1900"}, {"label": "b"}]})
    for bad in (None, "<svg>", {"type": "html", "html": "<b>"}, {"type": "flow", "nodes": [{"label": "only one"}]}):
        assert steps.clean_diagram(bad) is None
    # A step with a bad diagram keeps its explanation.
    raw = {**raw_step("explain"), "diagram": {"type": "flow", "nodes": "<script>"}}
    assert steps.build("explain", raw)["public"]["diagram"] is None


def test_a_written_grade_is_checked():
    rubric = ["a", "b"]
    g = steps.clean_written_grade({"outcome": "partial", "met": [0, 9, "x"], "feedback": "ok", "misconception": {"label": "L", "detail": "D"}}, rubric)
    assert g["outcome"] == "partial" and g["detail"]["met"] == [0] and g["misconception"] == "L"
    for bad in ({"outcome": "great", "feedback": "x"}, {"outcome": "correct"}, "correct"):
        with pytest.raises(steps.StepInvalid):
            steps.clean_written_grade(bad, rubric)


def test_sources_cited_must_exist():
    p = steps.build("mcq", {**raw_step("mcq"), "sources": [1, 2, 99, "3", True]}, valid_sources={1, 2})
    assert p["public"]["sources"] == [1, 2]


# ---- Reading a model's answer --------------------------------------------------


def test_an_answer_with_code_fences_inside_its_strings_is_read_whole():
    """A lesson about commands has fences inside its text. Unwrapping the first
    pair of fences found used to cut such an answer short, every time."""
    from app.study.ai import parse_json

    inner = "Run this:\n```\nSwitch# show vlan brief\n```\nthen read the table."
    import json as _json

    raw = "```json\n" + _json.dumps({"kind": "explain", "body_md": inner, "more": {"x": "```y```"}}) + "\n```"
    assert parse_json(raw)["body_md"] == inner
    assert parse_json(raw)["more"] == {"x": "```y```"}


def test_a_line_break_typed_inside_a_string_is_taken_as_written():
    from app.study.ai import parse_json

    assert parse_json('{"body_md": "line one\nline two"}') == {"body_md": "line one\nline two"}


def test_an_answer_that_stops_short_says_where_for_the_log_only():
    from app.study.ai import parse_json
    from app.study.steps import StepInvalid

    import pytest as _pytest

    with _pytest.raises(StepInvalid) as e:
        parse_json('{"a": [1, 2')
    assert str(e.value) == "no JSON object in the answer"
    with _pytest.raises(StepInvalid) as e:
        parse_json('{"a": "x", "b": {"c": 1}')
    assert str(e.value) == "the JSON was cut off or malformed"
    assert "character" in e.value.where


# ------------------------------------------------------------ real-model tuning


def test_a_written_answer_is_scored_by_how_much_of_it_was_there():
    full = rules.score_of(ev("explain_back", "partial", credit=1.0))
    some = rules.score_of(ev("explain_back", "partial", credit=0.5))
    none = rules.score_of(ev("explain_back", "partial", credit=0.0))
    assert full == pytest.approx(0.8) and some == pytest.approx(0.6) and none == pytest.approx(0.4)
    assert rules.score_of(ev("explain_back", "wrong", credit=0.4)) == pytest.approx(0.12)
    assert rules.score_of(ev("explain_back", "wrong")) == 0 and rules.score_of(ev("mcq", "partial")) == 0.5


def test_one_half_right_answer_does_not_knock_a_concept_flat():
    # What a real lesson did: 0.42, then an explain-back with two of five points made.
    after = rules.update_mastery(0.42, ev("explain_back", "partial", credit=0.4))
    assert after > 0.42
    assert rules.update_mastery(0.42, ev("explain_back", "wrong", credit=0.4)) > 0.28


def test_mastery_falls_more_slowly_than_it_rises():
    up = rules.update_mastery(0.5, ev("mcq")) - 0.5
    down = 0.5 - rules.update_mastery(0.5, ev("mcq", "wrong"))
    assert up > down > 0
    # Something already learned and then missed is forgetting: the full drop.
    assert 0.9 - rules.update_mastery(0.9, ev("mcq", "wrong"), settled=True) == pytest.approx(0.6 * 0.7 * 0.9)


def test_half_the_points_made_is_never_graded_wrong():
    rubric = ["a", "b", "c", "d"]
    g = steps.clean_written_grade({"outcome": "wrong", "met": [0, 2], "feedback": "ok"}, rubric)
    assert g["outcome"] == "partial"
    assert steps.clean_written_grade({"outcome": "wrong", "met": [0], "feedback": "ok"}, rubric)["outcome"] == "wrong"
