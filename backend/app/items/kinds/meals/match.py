"""Which saved meal somebody means: "my usual breakfast", "brekkie", "the
smoothy", "chicken bowl". Rules only, so it's at once and the same everywhere.

It would rather ask than guess: a name counts when every word of it is
accounted for, on both sides. Part of a name ("smoothie" for "Green
smoothie") is only good enough when nothing else fits it, and the caller
decides whether that's clear enough (``Found.sure``).
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from functools import lru_cache

from app.items.parts import newest

from .search import _WORD, CANON, _fold, stem

# Words that say "the one I always have" and not which one.
USUAL = {"usual", "regular", "normal", "typical", "standard", "everyday", "always"}
# Words around a name that don't change which one it is.
EMPTY = {"my", "the", "a", "an", "our", "some", "of", "with", "and", "meal", "own", "that", "this"}
SLOT_WORDS = {
    "breakfast": "breakfast", "brekkie": "breakfast", "brekky": "breakfast", "breaky": "breakfast", "breakky": "breakfast", "brekfast": "breakfast",
    "breakfeast": "breakfast", "brunch": "breakfast", "lunch": "lunch", "luncheon": "lunch", "dinner": "dinner", "diner": "dinner", "supper": "dinner",
    "tea": "dinner", "snack": "snacks", "snacks": "snacks", "dessert": "dinner",
}
_SAME = {"smoothy": "smoothie", "brekky": "breakfast", "brekkie": "breakfast", "breaky": "breakfast", "breakky": "breakfast", "sammy": "sandwich", "sanga": "sandwich", "sarnie": "sandwich", "toastie": "toasty"}
GOOD = 0.8  # below this, two words are different words


def words(text: str) -> list[str]:
    """The words of a name, singular and in one spelling."""
    out = []
    for w in _WORD.findall(_fold((text or "").replace("’", "").replace("'", "").replace("&", " and "))):
        w = _SAME.get(w, w)
        s = stem(CANON.get(w, w))
        out.append(stem(CANON.get(s, s)))
    return out


def plain(text: str) -> str:
    return " ".join(words(text))


@lru_cache(maxsize=1)
def _known() -> frozenset[str]:
    """Words that are foods by themselves: "cake" isn't a misspelt "coke"."""
    from .foods_db import builtin_foods

    more = "cake coke rice ice pork fork bean beef beer bread broad pear peas pea plum lamb wrap soup sour stew steak roast toast bagel pie pho ramen curry cherry berry corn port roll bowl salad pasta pesto pizza pita wine lime lemon melon date hot cold red green white black big small large hash mash"
    return frozenset(w for f in builtin_foods().values() for w in words(f["name"])) | frozenset(words(more))


def _distance(a: str, b: str, most: int) -> int:
    """Letters wrong, missing, extra or swapped; more than ``most`` is ``most + 1``."""
    if abs(len(a) - len(b)) > most:
        return most + 1
    before: list[int] = []
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        row = [i]
        for j, cb in enumerate(b, 1):
            row.append(min(prev[j] + 1, row[-1] + 1, prev[j - 1] + (ca != cb)))
            if i > 1 and j > 1 and ca == b[j - 2] and a[i - 2] == cb:
                row[-1] = min(row[-1], before[j - 2] + 1)
        before, prev = prev, row
        if min(row) > most:
            return most + 1
    return prev[-1]


def same_word(said: str, name: str) -> float:
    """1 the same, 0.85 a small spelling mistake, 0 another word."""
    if said == name:
        return 1.0
    if min(len(said), len(name)) < 4 or said[0] != name[0] or any(c.isdigit() for c in said + name):
        return 0.0
    if said in _known():
        return 0.0
    most = 1 if len(name) < 8 else 2
    return 0.85 if _distance(said, name, most) <= most else 0.0


def _pairs(said: list[str], name: list[str]) -> tuple[float, list[str], list[str]]:
    """How well the words found each other, and what stayed over on both sides."""
    left, over, total = list(name), [], 0.0
    for w in said:
        best = max(left, key=lambda n: same_word(w, n), default=None)
        s = same_word(w, best) if best is not None else 0.0
        if s <= 0:
            over.append(w)
            continue
        left.remove(best)  # type: ignore[arg-type]
        total += s
    n = len(said) - len(over)
    return (total / n if n else 0.0), over, left


def score(said: list[str], name: str) -> float:
    """1 the whole name, 0.8 and up the whole name misspelt or without its
    small words, around 0.6 only a part of it, 0 not this one."""
    full = words(name)
    core = [w for w in full if w not in EMPTY and w not in USUAL] or full
    mine = [w for w in said if w not in EMPTY]
    if not mine:
        return 0.0
    if mine == [w for w in full if w not in EMPTY]:
        return 1.0
    how, over, left = _pairs(mine, [w for w in full if w not in EMPTY])
    if not over and not left:
        return 0.9 + 0.1 * how - 0.01
    # "usual" may be left out, or said about a meal that isn't called that.
    bare = [w for w in mine if w not in USUAL]
    if not bare:
        return 0.0
    if bare == mine and all(w in SLOT_WORDS for w in bare) and any(w in USUAL for w in full):
        return 0.0  # "breakfast" is something they had, and not yet the usual one
    how, over, left = _pairs(bare, core)
    if over:
        return 0.0
    if not left:
        return 0.8 + 0.15 * how
    # Part of the name. A word for the time of day alone names no meal here.
    if all(w in SLOT_WORDS for w in bare):
        return 0.0
    return (0.45 + 0.2 * len(bare) / len(core)) * how


@dataclass
class Found:
    meal: dict | None = None
    choices: list[dict] = field(default_factory=list)
    sure: bool = False  # the whole name, not a part of it


def times_logged(data: dict, last: int = 60) -> Counter:
    """How often each saved meal was logged on the last ``last`` days in the diary."""
    out: Counter = Counter()
    days = data.get("days") or {}
    for d in newest(days, last):
        seen = {}
        for e in days[d].get("entries") or []:
            if e.get("meal_id"):
                seen[e.get("group") or e["meal_id"]] = e["meal_id"]
        out.update(seen.values())
    return out


def _stands_out(meals: list[dict], history: Counter) -> dict | None:
    """The one that's plainly the usual: had at least three times, and three times as often as the next."""
    ranked = sorted(meals, key=lambda m: -history[m["id"]])
    first, second = history[ranked[0]["id"]], history[ranked[1]["id"]] if len(ranked) > 1 else 0
    return ranked[0] if first >= 3 and first >= 3 * second else None


def find(meals: list[dict], ref: str, *, history: Counter | None = None, slot: str | None = None) -> Found:
    """``slot``: the meal of the day it is now, for a bare "my usual"."""
    m = next((m for m in meals if m["id"] == (ref or "").strip()), None)
    if m is not None:
        return Found(m, sure=True)
    said = words(ref)
    rated = [(max(score(said, n) for n in (m["name"], *(m.get("nicknames") or []))), m) for m in meals]
    top = max((s for s, _ in rated), default=0.0)
    if top >= GOOD:
        best = [m for s, m in rated if s >= min(top, 0.995) - 1e-9 or (top < 0.98 and s >= top - 0.06)]
        if len(best) == 1:
            return Found(best[0], sure=True)
        return Found(choices=best[:4])
    history = history or Counter()
    bare = [w for w in said if w not in EMPTY]
    if any(w in USUAL for w in bare) or not bare:
        times = [SLOT_WORDS[w] for w in _WORD.findall(_fold(ref)) if w in SLOT_WORDS]
        rest = [w for w in bare if w not in USUAL and w not in SLOT_WORDS and w != "breakfast"]
        at = times[0] if times else slot
        if not rest and at and bare:
            mine = [m for m in meals if m.get("slot") == at]
            if len(mine) == 1:
                return Found(mine[0], sure=True)
            if mine:
                one = _stands_out(mine, history)
                return Found(one, sure=True) if one else Found(choices=sorted(mine, key=lambda m: -history[m["id"]])[:4])
            return Found()
    if top > 0:
        part = [m for s, m in sorted(((s, m) for s, m in rated if s > 0), key=lambda x: -x[0]) if s >= top - 0.12]
        if len(part) == 1:
            return Found(part[0])
        return Found(choices=part[:4])
    return Found()
