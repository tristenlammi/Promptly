"""One line into a purchase, the same as the app reads it."""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pytest

from app.items.kinds.budget import kinds, say

CASES = json.loads((Path(__file__).parent / "data" / "budget_say.json").read_text(encoding="utf-8"))
TODAY = date.fromisoformat(CASES["today"])


@pytest.mark.parametrize("row", CASES["lines"], ids=lambda r: r[0])
def test_lines(row):
    text, name, cents, day, kind = row
    got = say.read_line(text, TODAY)
    assert got == {"name": name, "amount_cents": cents, "date": day, "kind": kind}


@pytest.mark.parametrize("text", CASES["not_a_purchase"])
def test_not_a_purchase(text):
    assert say.read_line(text, TODAY) is None


def test_what_they_chose_before_wins():
    assert say.read_line("shell 80", TODAY, {"shell": "home"})["kind"] == "home"
    assert say.read_line("smudge 8", TODAY, {"smudge": "misc"})["kind"] == "misc"
    # A kind this budget doesn't have isn't guessed.
    assert say.read_line("petrol 60", TODAY, {}, {"fuel"})["kind"] is None


def test_every_kind_has_a_name_and_every_old_one_a_place():
    from app.items.kinds.budget.defaults import DEFAULT_GROUPS

    old = {c[0] for _g, _n, cs in DEFAULT_GROUPS for c in cs if c[3] == "expense"}
    assert old == set(kinds.OLD_TO_NEW) and set(kinds.OLD_TO_NEW.values()) <= set(kinds.KIND_IDS) and len(kinds.KIND_IDS) == 10
