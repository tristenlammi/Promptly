"""A small lesson, written in one go.

One call to the model gives everything a concept needs: something to try, the
short explanation and two others, five checks from easy to hard, and a hard
one. It is kept on the concept (``StudyConcept.pack``), so moving on costs
nothing, a second look is there at once, and what isn't asked in the lesson
comes back in later reviews.

Every part is checked on its own (``steps.py``, ``hands.py``); a bad one is
left out rather than spoiling the rest. When no lesson can be had at all,
:func:`plain` makes one from what the plan and the learner's own pages already
say, so there is always something sensible to do.
"""
from __future__ import annotations

import uuid
from typing import Any

from app.study import rules, steps
from app.study.steps import StepInvalid

VERSION = 1
#: Fewer unseen questions than this left, and more are written.
LOW = 2
CHECKS = 5
MOST = 24

#: The kinds offered to the model, by how a step is practised.
KINDS_FOR = {
    "fact": ("mcq", "match_pairs", "number", "spot_error", "explain_back", "predict"),
    "process": ("order_steps", "worked_example", "spot_error", "mcq", "explain_back", "predict"),
    "principle": ("predict", "mcq", "spot_error", "explain_back", "match_pairs", "teach_student", "scenario"),
    "skill": ("number", "bars", "number_line", "worked_example", "spot_error", "mcq", "order_steps"),
    "language": ("build_sentence", "match_pairs", "mcq", "spot_error", "scenario"),
    "physical": ("do_it", "tap_notes", "order_steps", "mcq", "spot_error"),
}
#: Opening kinds: quick to have a go at, and marked at once.
OPENERS = ("predict", "mcq", "number", "bars", "number_line", "build_sentence", "tap_notes", "order_steps", "match_pairs", "spot_error", "do_it")


def kinds_for(nature: str, *, child: bool, recent: list[str] | tuple[str, ...] = (), title: str = "") -> list[str]:
    """Which kinds of question to ask for: those that suit it, those not just
    used first. A child isn't asked for sentences."""
    kinds = list(KINDS_FOR.get(nature, KINDS_FOR["principle"]))
    if child:
        kinds = [k for k in kinds if k not in rules.WRITING]
    if nature == "skill" and not any(w in title.lower() for w in ("fraction", "half", "halves", "quarter", "third", "eighth", "equal part", "same size")):
        kinds.remove("bars")
    last = list(recent)[-rules.RECENT :]
    kinds.sort(key=lambda k: last.count(k) > 1)
    return kinds[:6]


def _q(raw: Any, *, valid: set[int], kinds: set[str] | None = None, tool: str = "", lang: str = "", extra: list[str] | None = None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise StepInvalid("a question is an object")
    kind = raw.get("kind")
    if kind not in rules.KINDS or kind == "explain" or (kind in ("explore", "write_code") and kind not in (extra or [])):
        raise StepInvalid(f"kind {str(kind)[:20]!r} isn't one of those given")
    if kinds is not None and kind not in kinds:
        raise StepInvalid(f"{kind} can't be used here")
    if isinstance(raw.get("from"), list):
        raw = {**raw, "sources": raw["from"]}
    return {"kind": kind, "payload": steps.build(kind, raw, valid_sources=valid, tool=tool, lang=lang)}


def _tell(raw: Any, *, valid: set[int], tool: str = "") -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise StepInvalid("explain")
    return steps.build("explain", {**raw, "sources": raw.get("from") or raw.get("sources")}, valid_sources=valid, tool=tool)


def _item(kind: str, use: str, payload: dict[str, Any]) -> dict[str, Any]:
    return {"id": uuid.uuid4().hex[:10], "kind": kind, "use": use, "payload": payload, "used": None}


def gist(payload: dict[str, Any]) -> str:
    pub = payload["public"]
    return str(next((pub[k] for k in ("question_md", "prompt_md", "problem_md", "scenario_md", "intro_md", "opening_md", "task_md") if pub.get(k)), ""))


def check_pack(raw: Any, *, valid: set[int], tool: str = "", lang: str = "", child: bool = False, extra: list[str] | None = None) -> dict[str, Any]:
    """The model's small lesson, checked part by part. Raises
    :class:`StepInvalid`, with everything that was wrong, when too little of it
    can be used."""
    if not isinstance(raw, dict):
        raise StepInvalid("not an object")
    wrong: list[str] = []
    items: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add(raw_q: Any, use: str, where: str, kinds: set[str] | None = None) -> None:
        try:
            q = _q(raw_q, valid=valid, kinds=kinds, tool=tool, lang=lang, extra=extra)
        except StepInvalid as e:
            wrong.append(f"{where}: {e}")
            return
        words = " ".join(gist(q["payload"]).lower().split())
        if words in seen:
            wrong.append(f"{where}: the same question twice")
            return
        seen.add(words)
        items.append(_item(q["kind"], use, q["payload"]))

    if raw.get("open") is not None:
        add(raw["open"], "open", "open", set(OPENERS))
    try:
        items.append(_item("explain", "explain", _tell(raw.get("explain"), valid=valid, tool=tool)))
        told = True
    except StepInvalid as e:
        wrong.append(f"explain: {e}")
        told = False
    for i, w in enumerate(raw.get("ways") if isinstance(raw.get("ways"), list) else []):
        try:
            items.append(_item("explain", "way", _tell(w, valid=valid)))
        except StepInvalid as e:
            wrong.append(f"ways {i + 1}: {e}")
        if i == 1:
            break
    checks = raw.get("checks") if isinstance(raw.get("checks"), list) else []
    for i, c in enumerate(checks[:8]):
        add(c, "check", f"checks {i + 1}")
    if raw.get("hard") is not None:
        add(raw["hard"], "hard", "hard")
    good = [i for i in items if i["use"] == "check"]
    if not told or len(good) < 2:
        raise StepInvalid("; ".join(wrong[:6]) or "it needs an explanation and five checks")
    if not any(i["kind"] in rules.PRODUCTION or i["kind"] in rules.SELF_JUDGED for i in items if i["use"] in ("check", "hard")):
        raise StepInvalid("none of the checks has the learner make the answer themselves" + ("; " + "; ".join(wrong[:4]) if wrong else ""))
    if child and all(i["kind"] in rules.WRITING for i in good):
        raise StepInvalid("a child shouldn't have to write sentences: use the other kinds")
    return {
        "v": VERSION, "plain": False, "idea": steps._s(raw.get("idea"), 600), "can": _can(raw.get("can")), "items": items, "left_out": wrong[:8],
    }


def _can(v: Any) -> str:
    s = steps._s(v, 200)
    return s[0].upper() + s[1:] if s else ""


def check_spares(raw: Any, *, valid: set[int], seen: list[str]) -> list[dict[str, Any]]:
    """More questions for a concept that is running out."""
    qs = raw.get("checks") if isinstance(raw, dict) else None
    if not isinstance(qs, list):
        raise StepInvalid("checks")
    have = {" ".join(s.lower().split()) for s in seen}
    out, wrong = [], []
    for i, c in enumerate(qs[:6]):
        try:
            q = _q(c, valid=valid)
        except StepInvalid as e:
            wrong.append(f"checks {i + 1}: {e}")
            continue
        words = " ".join(gist(q["payload"]).lower().split())
        if words not in have:
            have.add(words)
            out.append(_item(q["kind"], "check", q["payload"]))
    if not out:
        raise StepInvalid("; ".join(wrong) or "all of these were asked before")
    return out


def plain(title: str, summary: str, objectives: list[str], cites: list[dict[str, Any]], quote: str = "") -> dict[str, Any]:
    """A lesson without a model: what the plan says this step comes down to,
    the learner's own page if there is one, and saying it back to themself."""
    body = summary.strip() or f"This step is about **{title.strip()}**."
    if quote:
        lines = quote.strip()[:900]
        body += "\n\nFrom your own pages:\n\n" + "\n".join(f"> {ln}" for ln in lines.splitlines() if ln.strip())
    points = [o for o in objectives if o][:4]
    tell = steps.build("explain", {"title": title, "body": body, "key_points": points})
    tell["public"]["cites"] = cites if quote else []
    say = steps.build("do_it", {
        "prompt": "Look away from the screen and say it out loud, in your own words, as if you were telling a friend.",
        "how": points or [title], "explain": "Saying it yourself is how it stays.",
    })
    write = steps.build("do_it", {"prompt": "Now make up an example of your own. Draw it, write it down or just think it through.", "how": [], "explain": ""})
    return {
        "v": VERSION, "plain": True, "idea": summary, "can": "",
        "items": [_item("explain", "explain", tell), _item("do_it", "check", say), _item("do_it", "check", write)], "left_out": [],
    }


def recall(title: str, summary: str) -> dict[str, Any]:
    """A question from memory that needs no model: say it, then look."""
    return steps.build("do_it", {"prompt": f"Without looking: what do you still know about **{title}**? Say it out loud.", "how": [], "explain": summary})


# -------------------------------------------------------------- using one


def tell_me(title: str, summary: str, objectives: list[str]) -> dict[str, Any]:
    """"What do you remember about it?", for a quiz in words."""
    good = (summary or title).strip()
    points = ([o for o in objectives if o.strip()] + [f"What {title} is", "Why it matters or how it is used"])[:3]
    return steps.build("explain_back", {"prompt": f"What do you remember about this: {title}?", "rubric": points, "model_answer": good, "hints": []})


def view(pack: dict[str, Any] | None) -> list[rules.Item]:
    return [rules.Item(id=i["id"], kind=i["kind"], use=i["use"], used=bool(i.get("used"))) for i in (pack or {}).get("items") or []]


def by_id(pack: dict[str, Any], item_id: str) -> dict[str, Any] | None:
    return next((i for i in pack.get("items") or [] if i["id"] == item_id), None)


def mark_used(pack: dict[str, Any], item_id: str, at: str) -> dict[str, Any]:
    """The pack with one item marked as shown (a new object: JSONB sees it)."""
    return {**pack, "items": [{**i, "used": at} if i["id"] == item_id else i for i in pack["items"]]}


def without(pack: dict[str, Any], item_id: str) -> dict[str, Any]:
    """The pack without one item (its answer turned out to be wrong)."""
    return {**pack, "items": [i for i in pack["items"] if i["id"] != item_id]}


def with_spares(pack: dict[str, Any], more: list[dict[str, Any]]) -> dict[str, Any]:
    """New questions put in; the oldest used ones make room."""
    items = [*pack["items"], *more]
    extra = len(items) - MOST
    if extra > 0:
        old = sorted((i for i in items if i.get("used") and i["use"] in ("check", "hard", "open")), key=lambda i: i["used"])[:extra]
        gone = {i["id"] for i in old}
        items = [i for i in items if i["id"] not in gone]
    return {**pack, "items": items}


def spares_left(pack: dict[str, Any] | None) -> int:
    return sum(1 for i in (pack or {}).get("items") or [] if i["use"] in ("check", "hard") and not i.get("used") and i["kind"] not in rules.SELF_JUDGED)


def asked(pack: dict[str, Any] | None) -> list[str]:
    return [gist(i["payload"])[:160] for i in (pack or {}).get("items") or [] if i["use"] != "explain" and i["use"] != "way" and gist(i["payload"])]


#: What the lesson looks like on the first page, by the first kind of step in it.
_ART = {"tap_notes": "notes", "bars": "bars", "number_line": "line", "number": "number", "build_sentence": "words", "write_code": "code"}


def art(pack: dict[str, Any] | None) -> str:
    """A picture for the first page: only the sort of thing it is, never what's asked."""
    return next((_ART[i["kind"]] for i in (pack or {}).get("items") or [] if i["kind"] in _ART), "")


def again(payload: dict[str, Any], kind: str) -> dict[str, Any]:
    """A question that was seen before, with its choices in another order."""
    import copy
    import random

    out = copy.deepcopy(payload)
    pub = out["public"]
    for k in ("options", "right", "tiles", "items"):
        if isinstance(pub.get(k), list):
            random.shuffle(pub[k])
    if kind == "order_steps" and [i["id"] for i in pub["items"]] == out["key"]["order"]:
        pub["items"].reverse()
    return out


__all__ = [
    "LOW", "MOST", "VERSION", "again", "art", "asked", "by_id", "check_pack", "check_spares", "gist", "kinds_for", "mark_used", "plain", "recall", "spares_left", "view", "with_spares", "without",
]
