"""Study's sums and the steps you do something in, on their own (no database,
no model): what counts as the same number, what a wrong one is told, and that
a slip in the teacher's own answer never gets as far as a learner.
"""
from __future__ import annotations

import time
from fractions import Fraction as F

import pytest

from app.study import hands, numbers, steps
from tests.study_kit import raw_step


@pytest.mark.parametrize("text,want", [
    ("7", F(7)), (" 0,5 ", F(1, 2)), ("0.5", F(1, 2)), ("1/2", F(1, 2)), ("2/4", F(1, 2)), ("½", F(1, 2)), ("50%", F(1, 2)),
    ("1 3/4", F(7, 4)), ("1¾", F(7, 4)), ("-3", F(-3)), ("−3", F(-3)), ("1 000", F(1000)), (".25", F(1, 4)), ("3.0", F(3)),
])
def test_a_number_is_read_the_way_people_write_it(text, want):
    assert numbers.read(text).value == want


@pytest.mark.parametrize("text", ["", "a lot", "1/0", "3/4/5", "1..2", "__import__('os')", "9" * 500, "1e999", "NaN", "inf"])
def test_what_isnt_a_number_is_said_and_never_marked(text):
    with pytest.raises(numbers.NotANumber) as e:
        numbers.read(text)
    assert str(e.value)


@pytest.mark.parametrize("sum_,want", [
    ("3/4 + 1/6", F(11, 12)), ("2 * (3 + 4)", F(14)), ("2^10", F(1024)), ("7 - 10", F(-3)), ("0.1 + 0.2", F(3, 10)), ("-2 * -3", F(6)), ("3 × 4 ÷ 2", F(6)),
])
def test_a_sum_is_worked_out_exactly(sum_, want):
    assert numbers.work_out(sum_) == want


@pytest.mark.parametrize("sum_", ["", "1/0", "2 +", "(1", "9^9^9", "2^100000", "abs(3)", "a+1", "().__class__", "1" + "+1" * 5000, "(" * 3000 + "1" + ")" * 3000])
def test_a_hostile_sum_is_refused_quickly(sum_):
    t = time.perf_counter()
    with pytest.raises(numbers.NotANumber):
        numbers.work_out(sum_)
    assert time.perf_counter() - t < 0.5


def marked(text, want, **kw):
    return numbers.mark(numbers.read(text), F(want), **kw)


def test_units_that_come_to_the_same_are_the_same():
    assert marked("1.5 m", "150", unit="cm").outcome == "correct" and marked("150 cm", "150", unit="cm").outcome == "correct"
    assert marked("150", "150", unit="cm").outcome == "correct"  # a forgotten unit is never held against them
    off = marked("150 m", "150", unit="cm")
    assert off.outcome == "partial" and "cm" in off.nudge
    assert marked("150 kg", "150", unit="cm").outcome != "correct"


def test_a_wrong_number_is_told_what_is_off_and_never_the_answer():
    for text, want in (("4/3", "3/4"), ("-5", "5"), ("120", "12"), ("41", "42"), ("9", "42"), ("5/12", "7/12")):
        m = marked(text, want)
        assert m.outcome == "wrong" and m.nudge and not hands.gives_away(m.nudge, want), (text, m)


def test_only_a_question_that_asks_for_the_simplest_form_wants_it():
    assert marked("2/4", "1/2").outcome == "correct"
    assert marked("2/4", "1/2", simplest=True).outcome == "partial"


# ----------------------------------------------------------------- the kinds


def made(kind, **over):
    return steps.build(kind, {**raw_step(kind), **over}, seed=4)


def test_an_answer_that_isnt_what_its_own_sum_comes_to_is_refused():
    with pytest.raises(steps.StepInvalid) as e:
        made("number", answer="5/6")
    assert "0.75" in str(e.value)  # told what it does come to, so it can be put right
    with pytest.raises(steps.StepInvalid):
        made("number", calc=None)
    with pytest.raises(steps.StepInvalid):
        made("number_line", answer="9/8")  # not on a step of the line
    with pytest.raises(steps.StepInvalid):
        made("bars", a="1/7", b="1/11")  # 77 pieces


def test_a_hint_or_a_nudge_that_gives_the_answer_away_is_dropped():
    p = made("number", hints=["It is 3/4.", "Keep the pieces the same size."], wrong=[{"answer": "3/8", "nudge": "No, it is 3/4"}])
    assert p["key"]["hints"] == ["Keep the pieces the same size."] and "3/4" not in str(p["key"]["wrong"])


def grade(kind, payload, answer):
    clean = steps.check_answer(kind, payload, answer)
    g = steps.grade_local(kind, payload, clean)
    return g["outcome"], *steps.nudge_for(kind, payload, clean, g)


def test_bars_keep_what_was_right():
    p = made("bars")
    assert grade("bars", p, {"text": "6/8"})[0] == "correct"
    outcome, nudge, _kept = grade("bars", p, {"text": "2/6", "pieces": 4})
    assert outcome != "correct" and nudge == "Cut the half in two first."
    assert made("bars", a="2/4", b="1/4")["public"]["bars"] == [{"top": 2, "bottom": 4}, {"top": 1, "bottom": 4}]  # as the question says it
    p = steps.build("bars", {"mode": "shade", "question": "Shade three quarters.", "a": "3/4"}, seed=1)
    assert grade("bars", p, {"pieces": 8, "shaded": 6})[0] == "correct"  # eighths will do
    assert grade("bars", p, {"pieces": 4, "shaded": 2})[0] == "partial"  # the cut is right


def test_a_sentence_keeps_the_part_that_stands():
    p = made("build_sentence")
    ids = {t["text"]: t["id"] for t in p["public"]["tiles"]}
    outcome, nudge, kept = grade("build_sentence", p, {"order": [ids["Yo"], ids["quieres"], ids["agua"]]})
    assert outcome != "correct" and nudge and kept == {"first": 1}
    with pytest.raises(steps.AnswerInvalid):
        steps.check_answer("build_sentence", p, {"order": ["t99"]})


def test_notes_may_come_in_any_order_unless_order_is_the_point():
    p = made("tap_notes")
    assert grade("tap_notes", p, {"notes": [64, 60]})[0] == "correct"
    assert grade("tap_notes", made("tap_notes", in_order=True), {"notes": [64, 60]})[0] != "correct"
    assert grade("tap_notes", p, {"notes": [60, 62]})[2] == {"notes": [60]}
    assert steps.build("tap_notes", {"prompt": "x", "notes": ["C#4"]}, seed=1)["key"]["notes"] == steps.build("tap_notes", {"prompt": "x", "notes": ["Db4"]}, seed=1)["key"]["notes"]


def test_what_is_done_away_from_the_screen_is_judged_by_the_one_who_did_it():
    p = made("do_it", notes=["E4", "nonsense"])
    assert p["public"]["notes"] is None and p["public"]["seconds"] == 30  # it can still be played
    assert [grade("do_it", p, {"went": w})[0] for w in ("easy", "getting", "hard")] == ["correct", "partial", "wrong"]
    with pytest.raises(steps.AnswerInvalid):
        steps.check_answer("do_it", p, {"went": "brilliantly"})
