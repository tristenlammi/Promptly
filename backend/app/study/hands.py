"""The steps you do something in: type a number, cut and shade a fraction bar,
drag along a number line, build a sentence, tap notes, and the ones done away
from the screen.

Each kind has the same four parts as the kinds in ``steps.py``: what the model
writes (checked here), what the browser is sent, how an answer is read, and
how it is marked. Nothing here asks a model. A sum is worked out by
``numbers.py`` and an answer key that doesn't come to what its own sum says is
refused, so a slip of the model never marks a child wrong.
"""
from __future__ import annotations

import random
import re
from collections import Counter
from fractions import Fraction
from math import lcm
from typing import Any

from app.study import numbers
from app.study.numbers import NotANumber

KINDS = ("number", "bars", "number_line", "build_sentence", "tap_notes", "do_it")
MAX_PIECES = 24
WENT = {"easy": "correct", "getting": "partial", "hard": "wrong"}


class Invalid(ValueError):
    """The model's step can't be used."""


class Bad(ValueError):
    """The learner's answer isn't in the shape this step takes. For the learner."""


def _s(v: Any, n: int = 400) -> str:
    return str(v if v is not None else "").strip()[:n]


def _need(v: Any, what: str, n: int = 1500) -> str:
    s = _s(v, n)
    if not s:
        raise Invalid(f"missing {what}")
    return s


def _value(v: Any, what: str) -> Fraction:
    if isinstance(v, bool):
        raise Invalid(f"{what}: not a number")
    try:
        return numbers.work_out(_s(v, 120))
    except NotANumber as e:
        raise Invalid(f"{what}: not a number") from e


def _frac(text: str) -> Fraction:
    return Fraction(text)


def _put(v: Fraction) -> str:
    return f"{v.numerator}/{v.denominator}"


def _wrong(raw: dict[str, Any], right: Fraction, shown: str) -> list[dict[str, str]]:
    """The wrong answers the model saw coming, each with its nudge. One that is
    right after all, or that gives the answer away, is dropped."""
    out: list[dict[str, str]] = []
    for w in raw.get("wrong") if isinstance(raw.get("wrong"), list) else []:
        if not isinstance(w, dict):
            continue
        nudge = _s(w.get("nudge"), 300)
        try:
            value = numbers.read(_s(w.get("answer"), 60)).value
        except NotANumber:
            continue
        if nudge and value != right and not gives_away(nudge, shown):
            out.append({"value": _put(value), "nudge": nudge})
    return out[:5]


def gives_away(text: str, answer: str) -> bool:
    """Whether a hint or a nudge has the answer in it."""
    a = " ".join(str(answer or "").lower().split())
    t = " ".join(str(text or "").lower().split())
    if not a:
        return False
    if re.fullmatch(r"[\d./, %-]+", a):
        return re.search(rf"(?<![\d/.,]){re.escape(a)}(?![\d/]|[.,]\d)", t) is not None
    return len(a) > 3 and re.search(rf"(?<!\w){re.escape(a)}(?!\w)", t) is not None


def _hints(raw: dict[str, Any], shown: str = "") -> list[str]:
    h = raw.get("hints")
    return [_s(x, 500) for x in h if _s(x) and not gives_away(_s(x), shown)][:3] if isinstance(h, list) else []


# ------------------------------------------------------------------- notes

_NOTE = re.compile(r"^([A-Ga-g])([#♯b♭]?)(-?\d)$")
_STEP = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
_NAMES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")


def midi(note: Any) -> int:
    """``C4`` is 60. A sharp and the flat that sounds the same are one key."""
    m = _NOTE.match(_s(note, 6))
    if m is None:
        raise Invalid(f"not a note: {_s(note, 12)}")
    n = 12 * (int(m.group(3)) + 1) + _STEP[m.group(1).upper()] + (1 if m.group(2) in ("#", "♯") else -1 if m.group(2) else 0)
    if not 36 <= n <= 96:
        raise Invalid("note out of range")
    return n


def note_name(n: Any) -> str:
    return f"{_NAMES[n % 12]}{n // 12 - 1}" if isinstance(n, int) else ""


def _span(notes: list[int]) -> tuple[int, int]:
    """The keys to draw: whole octaves from a C to a B, two at most."""
    lo, hi = min(notes) // 12 * 12, max(notes) // 12 * 12 + 11
    if hi - lo > 23:
        raise Invalid("the notes are more than two octaves apart")
    return lo, hi


# ------------------------------------------------------------------ building


def build(kind: str, raw: dict[str, Any], rng: random.Random) -> tuple[dict[str, Any], dict[str, Any]]:
    """``(public, key)`` from the model's raw step."""
    return _BUILD[kind](raw, rng)


def _build_number(raw: dict[str, Any], rng: random.Random) -> tuple[dict[str, Any], dict[str, Any]]:
    try:
        got = numbers.read(_need(raw.get("answer"), "answer", 60))
    except NotANumber as e:
        raise Invalid("answer: must be one number, like 7, 0.75 or 3/4") from e
    within = abs(_value(raw["within"], "within")) if raw.get("within") not in (None, "", 0, False) else Fraction(0)
    worked = _value(_need(raw.get("calc"), "calc (the sum that gives the answer)", 160), "calc")
    if abs(worked - got.value) > within:
        raise Invalid(f"calc comes to {numbers.show(worked)}, not to the answer {numbers.show(got.value)}: work it out again")
    unit = numbers.known_unit(raw.get("unit") or "") or got.unit
    label = "" if unit else _s(raw.get("unit"), 20)  # "apples": shown, not checked
    simplest = raw.get("simplest") is True and got.bottom is not None
    if simplest and not got.simplest:
        raise Invalid("the answer isn't in its simplest form")
    shown = numbers.show(got.value, got.form) + (f" {unit or label}" if (unit or label) and unit not in ("$", "£", "€") else "")
    if unit in ("$", "£", "€"):
        shown = unit + shown
    bare = numbers.show(got.value, got.form)
    pub = {"question_md": _need(raw.get("question"), "question"), "unit": unit or label, "pad": got.form if got.form in ("fraction", "mixed") else "number"}
    key = {
        "value": _put(got.value), "answer": shown, "unit": unit, "within": _put(within), "simplest": simplest, "calc": _s(raw.get("calc"), 160),
        "wrong": _wrong(raw, got.value, bare), "explain_md": _s(raw.get("explain"), 2000), "hints": _hints(raw, bare),
    }
    return pub, key


def _as_written(raw: Any, value: Fraction) -> dict[str, int]:
    """2/4 stays 2/4 on its bar when the question says 2/4."""
    m = re.fullmatch(r"\s*(\d{1,2})\s*/\s*(\d{1,2})\s*", str(raw))
    if m and 0 < int(m[2]) <= 12 and Fraction(int(m[1]), int(m[2])) == value:
        return {"top": int(m[1]), "bottom": int(m[2])}
    return {"top": value.numerator, "bottom": value.denominator}


def _build_bars(raw: dict[str, Any], rng: random.Random) -> tuple[dict[str, Any], dict[str, Any]]:
    mode = raw.get("mode") if raw.get("mode") in ("shade", "add", "take") else "shade" if raw.get("b") in (None, "") else "add"
    a = _value(raw.get("a"), "a")
    if a.denominator > 12 or a <= 0:
        raise Invalid("a: a fraction above 0 with at most 12 pieces")
    pub: dict[str, Any] = {"question_md": _need(raw.get("question"), "question"), "mode": mode}
    if mode == "shade":
        if a > 1:
            raise Invalid("a: at most one whole bar")
        want = a
        pub["pieces"] = list(range(2, 13))
    else:
        b = _value(raw.get("b"), "b")
        if b.denominator > 12 or b <= 0:
            raise Invalid("b: a fraction above 0 with at most 12 pieces")
        want = a + b if mode == "add" else a - b
        if want < 0 or want > 3 or a > 2 or b > 2:
            raise Invalid("keep the bars small: the answer is between 0 and 3")
        both = lcm(a.denominator, b.denominator)
        if both > MAX_PIECES:
            raise Invalid(f"the two bars need at most {MAX_PIECES} pieces in common")
        pub["bars"] = [_as_written(raw.get("a"), a), _as_written(raw.get("b"), b)]
        # Cuts they can try: every size that isn't silly, the ones that fit among them.
        pub["pieces"] = sorted({n for n in (*range(2, 13), both) if n <= MAX_PIECES})
    shown = numbers.show(want, "fraction")
    key = {
        "value": _put(want), "answer": shown, "wrong": _wrong(raw, want, shown), "explain_md": _s(raw.get("explain"), 2000), "hints": _hints(raw, shown),
        **({"together": both} if mode != "shade" else {}),
    }
    return pub, key


def _build_line(raw: dict[str, Any], rng: random.Random) -> tuple[dict[str, Any], dict[str, Any]]:
    lo, hi, step = _value(raw.get("from"), "from"), _value(raw.get("to"), "to"), _value(raw.get("step"), "step")
    if step <= 0 or hi <= lo:
        raise Invalid("from must be below to, and step above 0")
    n = (hi - lo) / step
    if n.denominator != 1 or not 2 <= n <= 60:
        raise Invalid("the line needs between 2 and 60 equal steps")
    want = _value(raw.get("answer"), "answer")
    if raw.get("calc") not in (None, "") and _value(raw.get("calc"), "calc") != want:
        raise Invalid("calc doesn't come to the answer")
    if not lo <= want <= hi or ((want - lo) / step).denominator != 1:
        raise Invalid("the answer must stand on one of the line's steps")
    marks = []
    for m in raw.get("marks") if isinstance(raw.get("marks"), list) else []:
        try:
            v = _value(m, "mark")
        except Invalid:
            continue
        if lo <= v <= hi and v != want and ((v - lo) / step).denominator == 1 and v not in marks:
            marks.append(v)
    for end in (lo, hi):
        if end not in marks and end != want:
            marks.append(end)
    shown = numbers.show(want, "fraction" if step.denominator > 1 and step.denominator not in (2, 5, 10, 100) else "")
    # Where the point starts: never on the answer.
    at = [i for i in range(int(n) + 1) if lo + i * step != want]
    pub = {
        "question_md": _need(raw.get("question"), "question"), "from": _put(lo), "to": _put(hi), "step": _put(step),
        "marks": [_put(m) for m in sorted(marks)[:12]], "start": _put(lo + at[0] * step), "unit": _s(raw.get("unit"), 12),
    }
    return pub, {"value": _put(want), "answer": shown, "wrong": _wrong(raw, want, shown), "explain_md": _s(raw.get("explain"), 2000), "hints": _hints(raw, shown)}


def _words(v: Any, what: str, lo: int, hi: int) -> list[str]:
    if isinstance(v, str):
        v = v.split()
    if not isinstance(v, list) or not lo <= len(v) <= hi:
        raise Invalid(f"{what}: between {lo} and {hi} pieces")
    return [_need(x, what, 60) for x in v]


def _build_sentence(raw: dict[str, Any], rng: random.Random) -> tuple[dict[str, Any], dict[str, Any]]:
    right = _words(raw.get("sentence"), "sentence", 2, 12)
    extra = _words(raw.get("extra"), "extra", 0, 5) if raw.get("extra") else []
    also = []
    for o in raw.get("also") if isinstance(raw.get("also"), list) else []:
        try:
            other = _words(o, "also", 2, 12)
        except Invalid:
            continue
        # Only an order the tiles can really make.
        if not Counter(w.lower() for w in other) - Counter(w.lower() for w in right + extra):
            also.append(other)
    tiles = [{"id": f"t{i + 1}", "text": t} for i, t in enumerate(right + extra)]
    for _ in range(8):
        rng.shuffle(tiles)
        if [t["text"] for t in tiles][: len(right)] != right:
            break
    lang = _s(raw.get("lang"), 8)
    pub = {"prompt_md": _need(raw.get("prompt"), "prompt"), "tiles": tiles, "lang": lang if re.fullmatch(r"[a-z]{2}(-[A-Za-z]{2})?", lang) else ""}
    whole = " ".join(right)
    return pub, {"right": [right, *also[:4]], "answer": whole, "explain_md": _s(raw.get("explain"), 2000), "hints": _hints(raw, whole)}


def _build_notes(raw: dict[str, Any], rng: random.Random) -> tuple[dict[str, Any], dict[str, Any]]:
    notes = raw.get("notes")
    if not isinstance(notes, list) or not 1 <= len(notes) <= 8:
        raise Invalid("notes: between 1 and 8")
    want = [midi(n) for n in notes]
    lo, hi = _span(want)
    ordered = raw.get("in_order") is True
    if not ordered and len(set(want)) != len(want):
        raise Invalid("the same note twice")
    pub = {"prompt_md": _need(raw.get("prompt"), "prompt"), "low": lo, "high": hi, "in_order": ordered, "names": raw.get("names") is not False, "count": len(want)}
    names = " ".join(_s(n, 6) for n in notes)
    return pub, {"notes": want, "answer": names, "explain_md": _s(raw.get("explain"), 2000), "hints": _hints(raw, names)}


def _build_do(raw: dict[str, Any], rng: random.Random) -> tuple[dict[str, Any], dict[str, Any]]:
    how = [_s(x, 200) for x in raw.get("how") if _s(x)][:5] if isinstance(raw.get("how"), list) else []
    pub: dict[str, Any] = {"prompt_md": _need(raw.get("prompt"), "prompt"), "how": how, "seconds": None, "beat": None, "notes": None}
    for k, lo, hi in (("seconds", 10, 600), ("beat", 40, 200)):
        v = raw.get(k)
        if isinstance(v, (int, float)) and not isinstance(v, bool) and lo <= v <= hi:
            pub[k] = int(v)
    notes = raw.get("notes")
    if isinstance(notes, list) and 1 <= len(notes) <= 16:
        try:
            pub["notes"] = [{"midi": midi(n), "name": _s(n, 4)} for n in notes]
        except Invalid:
            pub["notes"] = None  # still something to play, only not listened to
    return pub, {"explain_md": _s(raw.get("explain"), 1000), "hints": _hints(raw)}


_BUILD = {
    "number": _build_number, "bars": _build_bars, "number_line": _build_line, "build_sentence": _build_sentence, "tap_notes": _build_notes, "do_it": _build_do,
}


# ------------------------------------------------------------------ answers


def check_answer(kind: str, payload: dict[str, Any], answer: dict[str, Any]) -> dict[str, Any]:
    """What the learner did, checked and tidied. Raises :class:`Bad`."""
    pub = payload["public"]
    if kind == "number" or (kind == "bars" and pub["mode"] != "shade"):
        text = _s(answer.get("text"), 120)
        if not text:
            raise Bad("Type your answer first.")
        try:
            numbers.read(text)
        except NotANumber as e:
            raise Bad(str(e)) from e
        out: dict[str, Any] = {"text": text}
        if kind == "bars" and isinstance(answer.get("pieces"), int) and answer["pieces"] in pub["pieces"]:
            out["pieces"] = answer["pieces"]
        return out
    if kind == "bars":
        n, k = answer.get("pieces"), answer.get("shaded")
        if not isinstance(n, int) or isinstance(n, bool) or n not in pub["pieces"] or not isinstance(k, int) or isinstance(k, bool) or not 0 <= k <= n:
            raise Bad("Cut the bar and shade some pieces first.")
        return {"pieces": n, "shaded": k}
    if kind == "number_line":
        try:
            v = numbers.work_out(_s(answer.get("value"), 40))
        except NotANumber as e:
            raise Bad("Put the point on the line first.") from e
        lo, hi, step = (_frac(pub[k]) for k in ("from", "to", "step"))
        if not lo <= v <= hi or ((v - lo) / step).denominator != 1:
            raise Bad("Put the point on one of the marks.")
        return {"value": _put(v)}
    if kind == "build_sentence":
        order = answer.get("order")
        ids = {t["id"] for t in pub["tiles"]}
        if not isinstance(order, list) or not order or len(set(map(str, order))) != len(order) or not set(map(str, order)) <= ids:
            raise Bad("Put some words in the sentence first.")
        return {"order": [str(x) for x in order]}
    if kind == "tap_notes":
        notes = answer.get("notes")
        if not isinstance(notes, list) or not 1 <= len(notes) <= 16 or not all(isinstance(n, int) and not isinstance(n, bool) and pub["low"] <= n <= pub["high"] for n in notes):
            raise Bad("Tap some notes first.")
        return {"notes": notes if pub["in_order"] else sorted(set(notes))}
    if kind == "do_it":
        if answer.get("went") not in WENT:
            raise Bad("Say how it went.")
        out = {"went": answer["went"]}
        heard = answer.get("heard")
        if pub.get("notes") and isinstance(heard, int) and not isinstance(heard, bool) and 0 <= heard <= len(pub["notes"]):
            out["heard"] = heard  # how many of the notes the browser made out; the sound never leaves it
        return out
    raise Bad("Unknown step.")


def grade(kind: str, payload: dict[str, Any], answer: dict[str, Any]) -> dict[str, Any]:
    """``{outcome, feedback_md, misconception, detail, nudge, kept}``."""
    pub, key = payload["public"], payload["key"]
    out: dict[str, Any] = {"outcome": "wrong", "feedback_md": key.get("explain_md", ""), "misconception": None, "detail": {}, "nudge": "", "kept": None}
    if kind == "number" or (kind == "bars" and pub["mode"] != "shade"):
        got = numbers.read(answer["text"])
        m = numbers.mark(got, _frac(key["value"]), unit=key.get("unit", ""), within=_frac(key.get("within", "0")), simplest=bool(key.get("simplest")))
        out["outcome"], out["nudge"] = m.outcome, _foreseen(key, got.value) or m.nudge
        out["detail"] = {"answer": key["answer"], "value": _put(got.value)}
        if m.outcome == "correct" and key.get("unit") and not got.unit:
            out["detail"]["unit"] = key["unit"]
    elif kind == "bars":
        v, want = Fraction(answer["shaded"], answer["pieces"]), _frac(key["value"])
        out["detail"] = {"answer": key["answer"], "value": _put(v)}
        if v == want:
            out["outcome"] = "correct"
        elif answer["pieces"] % want.denominator == 0:
            out["outcome"], out["nudge"] = "partial", "The cut is right. Look again at how many pieces to shade."
            out["kept"] = {"pieces": answer["pieces"]}
        else:
            out["nudge"] = _foreseen(key, v) or "The bottom number says how many equal pieces the whole bar has. How many is that here?"
    elif kind == "number_line":
        v, want = _frac(answer["value"]), _frac(key["value"])
        out["detail"] = {"answer": key["answer"], "value": answer["value"]}
        if v == want:
            out["outcome"] = "correct"
        else:
            near = abs(v - want) <= _frac(pub["step"])
            out["outcome"] = "partial" if near else "wrong"
            out["nudge"] = _foreseen(key, v) or ("Very close: one step away. Count the steps from the last number you can see." if near
                                                 else "Work out what one step on this line is worth, then count along.")
    elif kind == "build_sentence":
        text = {t["id"]: t["text"] for t in pub["tiles"]}
        said = [text[i] for i in answer["order"]]
        rights = key["right"]
        low = [w.lower() for w in said]
        best = max(rights, key=lambda r: _prefix(low, [w.lower() for w in r]))
        kept = _prefix(low, [w.lower() for w in best])
        out["detail"] = {"answer": key["answer"]}
        if any(low == [w.lower() for w in r] for r in rights):
            out["outcome"] = "correct"
        else:
            out["outcome"] = "partial" if kept * 2 >= len(best) else "wrong"
            out["kept"] = {"first": kept}
            out["nudge"] = (
                "Everything you have is right. Something is still missing." if kept == len(said)
                else f"“{' '.join(said[:kept])}” is right. Look at what comes after it." if kept
                else "Try another first word."
            )
    elif kind == "tap_notes":
        want, got_n = key["notes"], answer["notes"]
        out["detail"] = {"answer": key["answer"], "notes": want}
        if pub["in_order"]:
            kept = _prefix(got_n, want)
            right = got_n == want
            out["kept"] = {"first": kept}
        else:
            both = set(got_n) & set(want)
            kept, right = len(both), set(got_n) == set(want)
            out["kept"] = {"notes": sorted(both)}
        if right:
            out["outcome"], out["kept"] = "correct", None
        else:
            out["outcome"] = "partial" if kept * 2 >= len(want) else "wrong"
            out["nudge"] = (
                "Those are right. There's one more to find." if not pub["in_order"] and set(got_n) < set(want) and len(want) - kept == 1
                else f"{'One is' if kept == 1 else f'{kept} are'} right and {'stays' if kept == 1 else 'stay'} lit. Try the {'rest' if len(want) - kept > 1 else 'last one'} again." if kept
                else "Count up from the note you know."
            )
    elif kind == "do_it":
        out["outcome"] = WENT[answer["went"]]
        n = len(pub.get("notes") or [])
        out["detail"] = {"self": True, **({"heard": answer["heard"], "of": n} if "heard" in answer else {})}
        if n and answer.get("heard") == n:
            out["outcome"] = "correct" if answer["went"] != "hard" else "partial"
            out["detail"]["self"] = False
    return out


def _prefix(a: list[Any], b: list[Any]) -> int:
    n = 0
    for x, y in zip(a, b):
        if x != y:
            break
        n += 1
    return n


def _foreseen(key: dict[str, Any], value: Fraction) -> str:
    return next((w["nudge"] for w in key.get("wrong") or [] if _frac(w["value"]) == value), "")


def foresaw(kind: str, payload: dict[str, Any], answer: dict[str, Any]) -> bool:
    """Whether the lesson has its own nudge for this wrong answer."""
    try:
        if kind == "bars" and "shaded" in answer:
            v = Fraction(answer["shaded"], answer["pieces"])
        else:
            v = numbers.read(answer["text"]).value if "text" in answer else _frac(answer["value"])
    except (NotANumber, KeyError, ValueError, ZeroDivisionError):
        return False
    return bool(_foreseen(payload["key"], v))


__all__ = ["Bad", "Invalid", "KINDS", "build", "check_answer", "foresaw", "gives_away", "grade", "midi"]
