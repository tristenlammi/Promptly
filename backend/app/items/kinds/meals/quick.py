"""Logging by a few words without waiting for a model: "log my usual
breakfast", "half a chicken bowl", "same as yesterday", "a glass of water".

One function for the box in Macros, every chat and voice: :func:`read` turns
the words into actions (or a question which meal is meant), :func:`do` runs
them for a person, with an undo. It only answers when *every* word is
accounted for. One word it doesn't know ("and a coffee", "how much is in my
smoothie") and it leaves the message alone: a model reads it then.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from app.items import days as D
from app.items.parts import ask
from app.items.spec import ActionError, ItemContext

from . import actions as A
from . import match, science
from .models import hydrate

MAX_WORDS = 24
_VERB = (
    r"(?:(?:i(?:'ve| have)?|we(?:'ve| have)?) )?(?:just |already )?(?:had|ate|eaten|drank|finished)|(?:i'm|im|i am) (?:having|eating|drinking)|i (?:have|eat|drink)|"
    r"having|eating|drinking|log|add|track|record|enter|put(?: down| in)?|note(?: down)?|write down"
)
_POLITE = r"(?:hey |hi |ok |okay |so |and |right |um |uh |promptly |yes |yep )*(?:please )?(?:(?:can|could|would|will) you (?:please )?(?:just )?|(?:can|could) i |i(?:'d| would) like (?:you )?to )?(?:please )?"
_END = (
    r"(?:please|thanks|thank you|thx|cheers|again|as well|too|now|just now|right now|today|for today|this (?:morning|afternoon|evening)|tonight|earlier|"
    r"(?:to|in|into|on|for) (?:my |the )?(?:macros|(?:food )?(?:diary|log)|food (?:diary|log)))"
)
_SLOT = r"(?:breakfast|brekkie|brekky|breaky|brunch|lunch|dinner|supper|tea|(?:a )?snacks?|dessert)"
_ONES = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "another": 1, "a couple of": 2, "a couple": 2}
_NUM = r"(?:\d+(?:[.,]\d+)?(?: 1/2)?|\d/\d|\d* ?[½¼¾]|one|two|three|four|five)"
_PART = r"(?:serves?|servings?|portions?|helpings?|times|plates?|bowls?|x)"
_DAY = re.sub(r"(?<!\\)\s+", "", D._DAY).replace("\\ ", " ")  # the same words, without the verbose layout
_WATER = {
    "ml": 1, "millilitre": 1, "milliliter": 1, "l": 1000, "litre": 1000, "liter": 1000, "glass": 250, "glas": 250, "cup": 240, "mug": 300, "bottle": 500, "can": 330,
    "floz": 29.57, "oz": 29.57,
}


@dataclass
class Act:
    action: str
    args: dict


@dataclass
class Read:
    acts: list[Act] = field(default_factory=list)
    choices: list[dict] = field(default_factory=list)  # saved meals it could be: ask which
    then: dict = field(default_factory=dict)  # what goes with the one they pick
    says: str = ""  # an answer without a change ("nothing was logged on Monday")


def tidy(text: str) -> str:
    s = " ".join((text or "").replace("’", "'").replace("‘", "'").lower().split())
    s = re.sub(r"[.!…]+$", "", re.sub(r"(?<!\d)[.!](?= )", ",", s)).strip()
    s = re.sub(r"\b(?:the )?day before yesterday\b", "2 days ago", s)
    return re.sub(r"\s*,\s*", ", ", s).strip(" ,")


def _number(s: str) -> float | None:
    s = s.strip().replace(",", ".")
    if s in _ONES:
        return float(_ONES[s])
    whole, _, frac = s.partition(" ") if " 1/2" in s else (s, "", "")
    try:
        if m := re.fullmatch(r"(\d*) ?([½¼¾])", s):
            return float(m[1] or 0) + {"½": 0.5, "¼": 0.25, "¾": 0.75}[m[2]]
        if m := re.fullmatch(r"(\d)/(\d)", s):
            return int(m[1]) / int(m[2]) if m[2] != "0" else None
        return float(whole) + (0.5 if frac else 0)
    except ValueError:
        return None


def amount(s: str) -> tuple[float, str, bool]:
    """(how much of it, the rest, whether they said a number): "half a
    chicken bowl" → 0.5, "chicken bowl"; "chicken bowl x2" → 2."""
    for pat, k in (
        (r"^(?:one|1) (?:and|&) (?:a )?(?:half|1/2|½) (?:times |x |of )?(?:my |the |an? )?", 1.5), (r"^(?:two|2) (?:and|&) (?:a )?half (?:of )?(?:my |the )?", 2.5),
        (r"^(?:a |one )?half(?: of)?(?: (?:my|the|an?|that))? ", 0.5), (r"^(?:an? )half ", 0.5), (r"^(?:a |one )?quarter(?: of)?(?: (?:my|the|an?))? ", 0.25),
        (r"^three quarters(?: of)?(?: (?:my|the|an?))? ", 0.75), (r"^(?:a )?(?:double|twice)(?: (?:my|the|portion of|serving of))? ", 2.0),
        (r"^(?:an?|one|1) (?:whole|full)(?: (?:portion|serve|serving) of)? ", 1.0), (r"^(?:another|one more)(?: (?:serve|serving|portion) of)? ", 1.0),
    ):
        if m := re.match(pat, s):
            return k, s[m.end():], True
    if m := re.match(rf"^({_NUM}) ?(?:{_PART} (?:of )?)?(?:my |the |of my |of )?", s):
        n = _number(m[1])
        if n and s[m.end():]:
            return n, s[m.end():], True
    if m := re.search(rf" (?:x ?({_NUM})|({_NUM}) ?(?:x|times)|(twice)|\(?(half)(?: of it)?\)?)$", s):
        n = 2.0 if m[3] else 0.5 if m[4] else _number(m[1] or m[2])
        if n:
            return n, s[: m.start()], True
    return 1.0, s, False


@dataclass
class _When:
    day: date | None = None  # None: today
    slot: str | None = None
    time: str | None = None
    said: bool = False


def _strip_end(s: str, today: date, small_hours: bool, *, days: bool = True) -> tuple[str, _When]:
    """Take "for breakfast", "yesterday", "at 7:30", "please" off the end (or a day off the start)."""
    w = _When()
    while True:
        before = s
        s = s.rstrip(" ,")
        if m := re.search(rf"(?:^|[ ,]){_END}$", s):
            s = s[: m.start()]
        elif w.slot is None and (m := re.search(rf"(?: |^)(?:for|at|as|with)(?: my| a| the)? ({_SLOT})$", s)) and m.start() > 0:
            w.slot, w.said, s = match.SLOT_WORDS[re.sub(r"^a ", "", m[1])], True, s[: m.start()]
        elif w.time is None and (m := re.search(r" (?:at|around|about) (\d{1,2})(?:[:.](\d\d))? ?(am|pm|a\.m|p\.m)?$", s)) and (m[2] or m[3]):
            h, mi = int(m[1]), int(m[2] or 0)
            h = h + 12 if (m[3] or "").startswith("p") and h < 12 else 0 if (m[3] or "").startswith("a") and h == 12 else h
            if h > 23 or mi > 59:
                break
            w.time, w.said, s = f"{h:02d}:{mi:02d}", True, s[: m.start()]
        elif days and w.day is None and (m := re.search(rf"(?: |^)(?:(?:for|to|on|from) )?(?:the )?({_DAY})$", s)) and m.start() > 0:
            day = _one_day(m[1], today, small_hours)
            if day is None:
                break
            if "night" in m[1] and w.slot is None:
                w.slot = "dinner"
            w.day, w.said, s = day, True, s[: m.start()]
        if s == before:
            break
    if days and w.day is None and (m := re.match(rf"(?:on |for )?({_DAY}),? (?=i |my |the |log |add |had |ate |half |a )", s)):
        day = _one_day(m[1], today, small_hours)
        if day is not None:
            w.day, w.said, s = day, True, s[m.end():]
    return s, w


def _one_day(said: str, today: date, small_hours: bool) -> date | None:
    """One day, and the last one that has been: "Monday" is last Monday (or today)."""
    got, certain = D.named(said, today, small_hours=small_hours)
    if not got or not certain:
        return None
    past = [d for d in got if d <= today]
    return max(past) if past else min(got)


# ------------------------------------------------------------------ the parts

_COPY = [
    rf"(?:the )?same(?: again)?(?: (?:thing|food|foods|stuff|meals?|everything))?(?: for (?P<s1>{_SLOT}))?(?: (?P<s2>{_SLOT}))? (?:as|like|from|(?:as |that |what )?(?:i|we) (?:had|ate)) (?:on )?(?P<d>{_DAY})(?:'s (?P<s3>{_SLOT}))?",
    rf"(?:copy|repeat|everything from|all of)(?: everything from| all of| from)? (?:on )?(?P<d>{_DAY})(?:'s (?P<s3>{_SLOT}|food|meals))?",
    rf"(?:copy|repeat) (?:the |my )?(?P<s2>{_SLOT}) (?:from|of) (?P<d>{_DAY})",
    rf"(?:the |my )?(?P<s2>{_SLOT}) (?:from|of|like|as) (?:on )?(?P<d>{_DAY})",
    rf"(?P<d>{_DAY})'s (?P<s3>{_SLOT})",
]
_COPY_RE = [re.compile(rf"^{p}(?: again)?$") for p in _COPY]


def _copy(s: str, w: _When, ctx: ItemContext, data: dict, small: bool, *, again: bool = False) -> Read | None:
    for rx in _COPY_RE:
        m = rx.match(s)
        if not m or (rx in _COPY_RE[-2:] and not again):  # "yesterday's lunch" by itself says what it was, not "again"
            continue
        g = m.groupdict()
        src = _one_day(g["d"], ctx.today, small)
        if src is None:
            return None
        dst = w.day or ctx.today
        said = next((g.get(k) for k in ("s1", "s2", "s3") if g.get(k) and g[k] not in ("food", "meals")), None) or w.slot
        slot = match.SLOT_WORDS[re.sub(r"^a ", "", said)] if said else ("dinner" if "night" in g["d"] else None)
        day = data["days"].get(src.isoformat()) or {}
        have = [e["slot"] for e in day.get("entries", []) if slot is None or e["slot"] == slot]
        where = A._on(ctx, src.isoformat())
        if not have or src == dst:
            what = f"for {A._slot_name(data, slot).lower()} " if slot else ""
            return Read(says=f"There's nothing {what}in your diary{where}, so I left today as it is.")
        args: dict[str, Any] = {"from_date": src.isoformat(), "to_date": dst.isoformat()}
        if slot:
            args["slots"] = [slot]
        else:
            # What they've had already isn't put in twice.
            done = {e["slot"] for e in (data["days"].get(dst.isoformat()) or {}).get("entries", [])}
            left = [x for x in dict.fromkeys(have) if x not in done]
            if not left:
                names = " and ".join(A._slot_name(data, x).lower() for x in dict.fromkeys(have))
                return Read(says=f"There's already something in {names}{A._on(ctx, dst.isoformat())}, so I added nothing. “Same {names.split(' and ')[0]} as {g['d']}” adds it anyway.")
            if done & set(have):
                args["slots"] = left
        return Read([Act("copy_day", args)])
    return None


def _water(s: str, w: _When) -> Read | None:
    m = re.fullmatch(rf"(half an?|an? half|an?|another|{_NUM})? ?(?:big |large |small |full )?([a-z ]+?)(?:e?s)?(?: of)?(?: the)? (?:tap |cold |sparkling |mineral |plain )?water", s)
    if not m or not (m[2].strip() in _WATER or m[2].strip().replace(" ", "") in _WATER):
        return None
    n = 0.5 if m[1] and "half" in m[1] else _number(m[1] or "a")
    ml = round((n or 0) * _WATER[m[2].strip().replace(" ", "")])
    if not 10 <= ml <= 5000:
        return None
    return Read([Act("log_water", {"ml": ml, **({"date": w.day.isoformat()} if w.day else {})})])


_ALONE = {"egg", "banana", "apple", "coffee", "toast", "rice", "chicken", "bread", "milk", "tea", "yogurt", "cheese", "salmon", "pasta", "snack"}
# No food by themselves: "my bowl" is one of theirs, "a bowl" is anybody's.
_DISH = {"bowl", "plate", "drink"}


def _clear(found: match.Found, said: str, theirs: bool) -> bool:
    """Is a part of the name enough? "My smoothie" for "Green smoothie", yes:
    that's what it is. "Chicken" for "Chicken bowl", no: that's a food."""
    mine = [w for w in match.words(said) if w not in match.EMPTY and w not in match.USUAL]
    if not mine or (len(mine) == 1 and (mine[0] in _ALONE or (mine[0] in _DISH and not theirs))):
        return False
    for m in [found.meal] if found.meal else found.choices:
        heads = {match.words(re.split(r" (?:on|with|and|&|\+) |,|\(", n)[0])[-1:][0] for n in (m["name"], *(m.get("nicknames") or [])) if match.words(n)}
        if mine[-1] not in heads:
            return False
    return True


def _part(s: str, data: dict, history: Any, now_slot: str, bound: bool) -> tuple[match.Found, float, bool] | None:
    """One thing in the message: which saved meal, how much. ``bound``: they
    said log/my/usual, so it's about their own."""
    whole = match.find(data["meals"], s, history=history, slot=now_slot)
    if whole.sure:
        return whole, 1.0, False
    k, rest, said = amount(s)
    # "2 smoothies": the number is one of these, and not part of a name.
    found = match.find(data["meals"], rest, history=history, slot=now_slot) if said else whole
    mine = bool(re.search(r"\b(?:my|our|usual)\b", s))
    if not 0 < k <= 5:
        return None
    if found.sure or (found.choices and match.find(data["meals"], rest).meal is None and _full(found, rest)):
        return found, k, said or mine
    if (found.meal or found.choices) and (mine or bound) and _clear(found, rest, mine):
        return found, k, True
    return None


def _full(found: match.Found, said: str) -> bool:
    w = match.words(said)
    return all(max(match.score(w, n) for n in (m["name"], *(m.get("nicknames") or []))) >= match.GOOD or any(x in match.USUAL for x in w) for m in found.choices)


def read(text: str, data: dict, ctx: ItemContext, *, loose: bool = False, just: str | None = None) -> Read | None:
    """What these words log, or None when it isn't (surely) a job for rules.

    ``loose``: typed into Macros' own box, where a bare "smoothie" is something
    eaten. ``just``: what was logged a moment ago, for "only one egg".
    ``data`` is the full file (:func:`models.hydrate`)."""
    s = tidy(text)
    if not s or len(s.split()) > MAX_WORDS or "\n" in (text or "").strip():
        return None
    asked = s.endswith("?")
    s = s.rstrip("? ")
    small = ctx.now.date() != ctx.today
    m = re.match(rf"^{_POLITE}", s)
    polite = bool(m and re.search(r"\b(?:you|i|like)\b", m[0]))
    s = s[m.end():] if m else s
    if asked and not (polite or loose):
        return None
    if just and (fixed := _fix(s, data, just)) is not None:
        return fixed
    verb = re.match(rf"^(?:{_VERB}) (?:down )?", s)
    for days in (False, True):  # "same as yesterday" first, then "same as Monday, for yesterday"
        rest, w = _strip_end(s[verb.end():] if verb else s, ctx.today, small, days=days)
        if (got := _copy(rest, w, ctx, data, small, again=" again" in s)) is not None:
            return got
    s = rest
    if not verb and (verb := re.match(rf"^(?:{_VERB}) (?:down )?", s)):  # "yesterday I had…"
        s = s[verb.end():]
    if not s:
        return None
    if (verb or loose) and (got := _water(s, w)) is not None:
        return got
    history = match.times_logged(data)
    now_slot = w.slot or A._guess_slot(data, ctx)
    bound = bool(verb or polite or loose)
    one = _part(s, data, history, now_slot, bound)
    parts = [one] if one else []
    if not one and (usual := _usual_of(s, data, ctx, w)) is not None:
        return usual
    if not one:
        bits = [b for b in re.split(r",? (?:and|plus|&|\+|with) |, ", s) if b]
        if len(bits) < 2 or len(bits) > 6:
            return None
        for b in bits:
            got_one = _part(b, data, history, now_slot, bound)
            if got_one is None or got_one[0].meal is None:
                return None
            parts.append(got_one)
    if not (bound or w.said or any(said for _, _, said in parts)) and not re.match(r"^(?:my|our|the usual|usual|another)\b", s):
        return None  # just a name, in a chat: it could be about anything
    where: dict[str, Any] = {}
    if w.day:
        where["date"] = w.day.isoformat()
    if w.slot:
        where["slot"] = w.slot if any(x["id"] == w.slot for x in A._slots(data)) else None
    out = Read()
    for found, k, _said in parts:
        args = {**{a: v for a, v in where.items() if v}, **({"servings": k} if k != 1 else {}), **({"time": w.time} if w.time else {})}
        if found.meal is None:
            return Read(choices=found.choices, then=args)
        out.acts.append(Act("log_saved_meal", {"meal": found.meal["id"], **args}))
    return out


def page_day(text: str, day: str | None) -> str | None:
    """The day a page shows, unless the words are about today."""
    return None if day and re.search(r"\b(?:today|tonight|now|this (?:morning|afternoon|evening))\b", tidy(text)) else day


def on_day(got: Read | None, day: str | None) -> Read | None:
    """The day the page shows, for whoever named none: with yesterday open,
    the box adds to yesterday."""
    if got is None or not day:
        return got
    for a in got.acts:
        if a.action in ("log_saved_meal", "log_usual", "log_water"):
            a.args.setdefault("date", day)
    if got.choices:
        got.then.setdefault("date", day)
    return got


def _usual_of(s: str, data: dict, ctx: ItemContext, w: _When) -> Read | None:
    """"My usual lunch" when they never saved one: the lunch they nearly always have."""
    from . import suggest

    k, rest, _ = amount(s)
    m = re.fullmatch(rf"(?:(?:my|the|our) )?(?:usual|regular|normal)(?: ({_SLOT}))?", rest) or re.fullmatch(rf"(?:(?:my|the|our) )?(?:usual|regular|normal)(?: ({_SLOT}))?", s)
    if not m or not 0 < k <= 5:
        return None
    slot = match.SLOT_WORDS[re.sub(r"^a ", "", m[1])] if m[1] else w.slot or A._guess_slot(data, ctx)
    if all(x["id"] != slot for x in A._slots(data)) or suggest.habit(data, slot, ctx.today) is None:
        return None
    return Read([Act("log_usual", {"slot": slot, **({"date": w.day.isoformat()} if w.day else {}), **({"servings": k} if k != 1 else {})})])


def _fix(s: str, data: dict, just: str) -> Read | None:
    """"Actually only one egg", "make that half": about what was just logged."""
    try:
        _d, _day, es = A.group_of(data, just)
    except ActionError:
        return None
    lead = r"(?:no,? )?(?:sorry,? )?(?:oops,? )?"
    m = re.match(rf"^{lead}(?:actually,? )?(?:it was |that was |i (?:had|ate) |make (?:it|that) |change (?:it|that) to )?(?:only |just |really )?(?P<x>.+?)(?: actually| instead| though)?$", s)
    if not m or not re.search(r"\b(?:actually|only|just|make|change|sorry|oops|no|it was|that was)\b", s[: m.start("x")] + (s[m.end("x"):] or "")):
        return None
    x = m["x"].strip()
    if n := {"half": 0.5, "half of it": 0.5, "half of that": 0.5, "a half": 0.5, "a quarter": 0.25, "double": 2.0, "twice": 2.0, "one": 1.0, "two": 2.0, "one and a half": 1.5}.get(x) or (_number(x) if re.fullmatch(_NUM, x) else None):
        if not 0 < n <= 5:
            return None
        if es[0].get("meal_id"):
            return Read([Act("change_logged", {"logged": just, "servings": n})])
        if len(es) == 1:
            how = {"amount": n} if n >= 1 else {"amount": A._neat(es[0]["amount"] * n)}
            return Read([Act("edit_entry", {"entry_id": es[0]["id"], **how})])
        return Read([Act("change_logged", {"logged": just, "times": n})]) if n != 1 else None
    k, name, said = amount(x)
    if not said:
        m2 = re.match(r"^an? ", x)
        if not m2:
            return None
        k, name = 1.0, x[m2.end():]
    from .search import score

    rated = sorted(((score(e["name"], e.get("brand", ""), name), i) for i, e in enumerate(es)), reverse=True)
    if not rated or rated[0][0] < 1 or (len(rated) > 1 and rated[1][0] >= rated[0][0]):
        return None
    e = es[rated[0][1]]
    return Read([Act("edit_entry", {"entry_id": e["id"], "amount": k if k >= 1 or e["amount"] <= 1 else A._neat(e["amount"] * k)})])


def pick(text: str, choices: list[dict]) -> dict | None:
    """The answer to "which one?": "the green one", "the second", its name."""
    s = re.sub(r"\b(?:the|one|please|my|meal|it's|its|it was|i mean)\b", " ", tidy(text).rstrip("?"))
    s = " ".join(s.split())
    order = {"first": 0, "1st": 0, "1": 0, "second": 1, "2nd": 1, "2": 1, "third": 2, "3rd": 2, "3": 2, "fourth": 3, "4": 3, "last": len(choices) - 1}
    if s in order and 0 <= order[s] < len(choices):
        return choices[order[s]]
    if not s or len(s.split()) > 6:
        return None
    w = match.words(s)
    hit = [m for m in choices if w and all(any(match.same_word(x, n) for n in match.words(m["name"])) for x in w)]
    return hit[0] if len(hit) == 1 else None


# ------------------------------------------------------------ for a person


@dataclass
class Said:
    """What was done, ready to say: "Logged Usual breakfast to Breakfast today: 420 calories"."""

    says: str
    file: str
    title: str
    ok: bool = True
    undo: dict | None = None
    actions: list[dict] = field(default_factory=list)
    choices: list[dict] = field(default_factory=list)
    then: dict = field(default_factory=dict)
    logged: str | None = None  # the group, to change the amount of
    left: str = ""
    doc: Any = None  # the file as it is now

    def pending(self) -> dict | None:
        return {"choices": [{"id": c["id"], "name": c["name"]} for c in self.choices], "then": self.then} if self.choices else None


def ask_which(choices: list[dict], how: float | None = None) -> str:
    names = [c["name"] for c in choices]
    much = A.times_words(how or 1)
    return f"Which one{f', for {much}' if much else ''}: {', '.join(names[:-1])} or {names[-1]}?"


async def run(db: Any, user: Any, row: Any, doc: Any, got: Read, *, label: str = "Before a change from chat") -> Said:
    """Do what was read. Saves and commits, with what Undo needs."""
    from app.items import service, undo
    from app.items.registry import get_spec

    title = service.title_of(row)
    if got.choices:
        return Said(ask_which(got.choices, got.then.get("servings")), str(row.id), title, choices=got.choices, then=got.then)
    if got.says:
        return Said(got.says, str(row.id), title, ok=False)
    spec = get_spec("meals")
    ctx = service.make_context(db, user, row.id, spec)
    data = service.copy_of(doc.data)
    out = []
    try:
        for act in got.acts:
            out.append((act, await service.run_action(ctx, spec, data, act.action, act.args)))
        version = await service.save_data(db, user, row, doc, data, base_revision=None, source="ai", keep_version=True, version_label=label)
    except (ActionError, service.ItemError) as e:
        await db.rollback()
        return Said(str(e), str(row.id), title, ok=False)
    kept = await undo.remember(db, user, row, version, doc)
    await db.commit()
    full = hydrate(doc.data)
    last = out[-1][1].result or {}
    left = ""
    if any(a.action != "log_water" for a, _ in out) and (last.get("date") or ctx.today.isoformat()) == ctx.today.isoformat():
        left = left_today(full, ctx)
    return Said(
        ". ".join(o.summary for _, o in out) + ".", str(row.id), title, undo=kept, left=left,
        actions=[{"action": a.action, "args": a.args, "summary": o.summary, "result": o.result} for a, o in out],
        doc=doc,
        logged=last.get("group") or (last.get("entry_ids") or [None])[0] or (last.get("entry") or {}).get("id"),
    )


def left_today(data: dict, ctx: ItemContext) -> str:
    """"900 calories left today." — said without a word of praise or blame."""
    tgt = science.targets_for(data["targets"], ctx.today.isoformat())
    if not data["profile"].get("onboarded") or not tgt.get("kcal"):
        return ""
    rem = A._remaining(data, ctx.today.isoformat())
    if rem["kcal"] < 0:
        return f"That's {A.energy(data, -rem['kcal'])} over your target for today."
    return f"{A.energy(data, rem['kcal'])} left today."


async def means_food(db: Any, user: Any, text: str, *, just: str | None = None, pending: dict | None = None) -> bool:
    """Would :func:`do` do (or ask) something? Touches nothing: a locked phone
    is asked to unlock first."""
    from app.items import service
    from app.items.registry import get_spec

    if not text or len(text) > 240 or (found := await service.primary_file(db, user, "meals", recent=True)) is None:
        return False
    data, ctx = found[1].data, service.make_context(db, user, found[0].id, get_spec("meals"))
    ids = [c.get("id") for c in (pending or {}).get("choices") or []]
    if ids and pick(text, [m for m in data.get("meals") or [] if m["id"] in ids]) is not None:
        return True
    return await ask(db, data, lambda d: read(text, hydrate(d), ctx, just=just)) is not None


async def do(
    db: Any, user: Any, text: str, *, loose: bool = False, just: str | None = None, pending: dict | None = None, file_id: Any = None, shown: str | None = None
) -> Said | None:
    """The whole thing for a person: their own Macros, today by their own
    clock. None: not for rules (nothing was touched)."""
    from app.items import service
    from app.items.registry import get_spec

    if not text or len(text) > 240:
        return None
    row, doc = None, None
    if file_id is not None:
        try:
            row, doc, access = await service.load(db, user, file_id, need="edit", lock=True, recent=True)
        except service.ItemNotFound:
            return None
    else:
        found = await service.primary_file(db, user, "meals", recent=True)
        if found is None:
            return None
        row, doc = found
    if doc.kind != "meals":
        return None
    ctx = service.make_context(db, user, row.id, get_spec("meals"))
    data = doc.data
    got: Read | None = None
    if pending:
        ids = [c.get("id") for c in pending.get("choices") or []]
        one = pick(text, [m for m in data.get("meals") or [] if m["id"] in ids])
        if one is not None:
            got = Read([Act("log_saved_meal", {"meal": one["id"], **(pending.get("then") or {})})])
    if got is None:
        got = on_day(await ask(db, data, lambda d: read(text, hydrate(d), ctx, loose=loose, just=just)), page_day(text, shown))
    if got is None:
        return None
    if file_id is None:  # now for real: with the file locked, on what it holds then
        row, doc, _ = await service.load(db, user, row.id, need="edit", lock=True, recent=True)
    return await run(db, user, row, doc, got)


__all__ = ["Read", "Said", "amount", "ask_which", "do", "left_today", "means_food", "on_day", "page_day", "pick", "read", "run", "tidy"]
