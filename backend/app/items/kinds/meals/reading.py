"""What was typed into the box, as foods: "two eggs, toast and a burger" → a
line each, with a portion, a number and a way to change it, before anything is
logged. No model: the person's meals, foods, recipes and earlier entries come
first, then the built-in list, then usual dishes (which are guesses, and say
what they assume). A food nobody here knows is a line without a number; a model
may guess it (``guess.py``), or the person says it.

A line: ``name``, ``what`` (its portion), ``count`` × ``one`` (the numbers of
one), ``step`` (what plus and minus do), ``guess``/``why``, and ``log`` (what
:func:`actions.log_lines` needs to log one of it).
"""
from __future__ import annotations

import re
from datetime import timedelta
from typing import Any

from app.items.spec import ItemContext

from . import actions as A
from . import match, quick, recipes, science
from .dishes import aliases, dishes
from .foods_db import builtin_foods

MOST_LINES = 14
_WORDS = {
    "a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "dozen": 12,
    "some": 1, "couple": 2, "few": 3, "another": 1,
}
_N = r"(?:\d+(?:[.,]\d+)?(?: \d/\d)?|\d/\d|\d* ?[½¼¾]|" + "|".join(_WORDS) + ")"
_METRIC = {
    "g": ("g", 1), "gr": ("g", 1), "gram": ("g", 1), "gramme": ("g", 1), "kg": ("g", 1000), "kilo": ("g", 1000), "ml": ("ml", 1), "millilitre": ("ml", 1), "milliliter": ("ml", 1),
    "l": ("ml", 1000), "litre": ("ml", 1000), "liter": ("ml", 1000), "oz": ("oz", 1), "ounce": ("oz", 1),
}
# How people say a portion → what to look for in a food's own servings.
_IN = {
    "slice": ("slice",), "piece": ("piece", "slice", "square"), "bit": ("piece",), "glass": ("glass", "cup"), "bowl": ("bowl", "plate", "cup"), "plate": ("plate", "bowl", "cup"), "cup": ("cup",), "mug": ("mug", "cup"),
    "handful": ("handful", "cup"), "scoop": ("scoop",), "can": ("can",), "tin": ("can",), "bottle": ("bottle",), "pot": ("pot",), "tub": ("pot",), "tablespoon": ("tbsp",), "tbsp": ("tbsp",), "spoon": ("tbsp",), "spoonful": ("tbsp",),
    "dollop": ("tbsp",), "teaspoon": ("tsp", "pat"), "tsp": ("tsp", "pat"), "serve": (), "serving": (), "portion": (), "helping": (), "rasher": ("rasher", "slice"), "strip": ("slice",), "fillet": ("fillet",), "bar": ("bar",), "packet": ("bag",), "bag": ("bag",),
    "square": ("square",), "pint": ("pint",), "schooner": ("schooner",), "splash": ("splash",), "shot": ("shot",), "breast": ("breast",), "thigh": ("thigh",), "stick": ("stalk",), "clove": ("clove",), "wedge": ("wedge",), "cob": ("cob",), "loaf": (),
}
_SIZE = {"small": 0.75, "little": 0.75, "mini": 0.5, "medium": 1.0, "regular": 1.0, "normal": 1.0, "large": 1.3, "big": 1.3, "huge": 1.6, "giant": 1.6}
_CONT = "|".join(sorted((rf"{re.escape(k)}(?:e?s)?" for k in _IN), key=len, reverse=True))
# Containers that measure something out rather than being one of it.
_HEAP = ("cup", "bowl", "handful", "glass", "can", "bag", "box", "block", "serve", "plate", "wedge", "cob", "oz", "lb", "tbsp", "takeaway")
_QUESTION = re.compile(
    r"^(?:how|what|what's|whats|why|when|which|who|should|can i|could i|is|are|was|did|do|does|am i|tell me|show me|help|explain|suggest|recommend|give me|plan|compare|find|make me|create|set|change my|delete|remove)\b"
)


def _n(x: float) -> str:
    return f"{round(x, 2):g}"


def number(s: str) -> float | None:
    s = s.strip()
    if s in _WORDS:
        return float(_WORDS[s])
    if m := re.fullmatch(r"(\d+) (\d)/(\d)", s):
        return int(m[1]) + int(m[2]) / int(m[3]) if m[3] != "0" else None
    return quick._number(s)


class Piece:
    """One food as said: "2 big slices of toast"."""

    def __init__(self, said: str) -> None:
        self.said = said
        self.count, self.counted, self.vague = 1.0, False, False
        self.unit: str | None = None  # g / ml / oz
        self.into: str | None = None  # slice, glass…
        self.size = 1.0
        self.size_word = ""
        s = said.strip(" ,.")
        if m := re.match(rf"^({_N}) ?({'|'.join(sorted(_METRIC, key=len, reverse=True))})s?\b(?: of)? (.+)$", s) or None:
            self._metric(m[1], m[2])
            s = m[3]
        elif m := re.match(rf"^(.+?),? \(?(\d+(?:[.,]\d+)?) ?({'|'.join(sorted(_METRIC, key=len, reverse=True))})s?\)?$", s):
            self._metric(m[2], m[3])
            s = m[1]
        else:
            if m := re.match(r"^(?:a |one )?half(?: of)?(?: an?| my| the)? (.+)$", s):
                self.count, self.counted, s = 0.5, True, m[1]
            elif m := re.match(rf"^({_N}) and a half (.+)$", s):
                self.count, self.counted, s = (number(m[1]) or 1) + 0.5, True, m[2]
            elif m := re.match(rf"^(?:a )?({_N})(?: x|x)?(?: of)? (.+)$", s):
                n = number(m[1])
                if n:
                    self.count, self.vague, s = n, m[1] in ("some", "few", "couple"), m[2]
                    self.counted = m[1] not in ("a", "an", "some", "another")
            elif m := re.match(rf"^(.+?) x ?(\d+)$", s):
                self.count, self.counted, s = float(m[2]), True, m[1]
            s = self._sized(s)
            if m := re.match(rf"^({_CONT}) of (.+)$", s) or re.match(r"^(tbsps?|tsps?|tablespoons?|teaspoons?|cups?|slices?) (.+)$", s):
                self.into = self._one(m[1])
                s = self._sized(re.sub(r"^(?:the|my) ", "", m[2]))
        self.rest = re.sub(r"^(?:of |the |my |some |fresh |plain )+", "", s).strip()

    def _metric(self, n: str, unit: str) -> None:
        self.unit, k = _METRIC[unit]
        self.count, self.counted = round((number(n) or 0) * k, 2), True

    def _sized(self, s: str) -> str:
        if (m := re.match(rf"^({'|'.join(_SIZE)}) (.+)$", s)) and not self.size_word:
            self.size, self.size_word = _SIZE[m[1]], m[1]
            return m[2]
        return s

    @staticmethod
    def _one(w: str) -> str:
        for k in (w, w[:-1], w[:-2]):
            if k in _IN:
                return k
        return w


# ---------------------------------------------------------------- one line


def _line(name: str, what: str, one: dict, log: dict, *, count: float = 1, step: float = 1, source: str, guess: bool = False, why: str = "", per: str = "") -> dict:
    keep = {k: round(float(one.get(k) or 0), 3) for k in ("kcal", "protein", "carbs", "fat", "fibre", "sodium")}
    return {"name": name, "what": what, "one": keep, "count": round(count, 3), "step": step, "log": log, "source": source, "guess": guess, "why": why, **({"per": per} if per else {})}


def _step(count: float) -> float:
    return 0.5 if count % 1 or count < 1 else 1


_LEAD = re.compile(r"^(\d+(?:\.\d+)?)(?:/(\d+))? ")


def _serving(food: dict, p: Piece, prefer: int | None) -> tuple[dict | None, float, bool]:
    """(serving, how many of it, whether that's assumed) for a food with its own servings."""
    all_ = food.get("servings") or []
    if not all_:
        return None, 1, True
    labels = [s["label"].lower() for s in all_]
    if p.into:
        for want in _IN.get(p.into, ()):
            i = next((i for i, x in enumerate(labels) if want in x), None)
            if i is not None:
                n = _lead(labels[i])
                return all_[i], p.count / n if n > 1 else p.count, False
        return _default(food, prefer), p.count, bool(_IN.get(p.into))
    if p.size_word:
        same = {"big": "large", "huge": "large", "giant": "large", "little": "small", "normal": "medium", "regular": "medium"}.get(p.size_word, p.size_word)
        i = next((i for i, x in enumerate(labels) if same in x), None)
        if i is not None:
            p.size = 1.0
            return all_[i], p.count, False
    s = _default(food, prefer)
    if s is None:
        return None, p.count, True
    label = s["label"].lower()
    if p.counted and p.count >= 2:
        if m := re.search(r"\((\d+)\b", label):  # "1 handful (23)": ten almonds
            return s, p.count / int(m[1]), False
        n = _lead(label)
        if n > 1 and not any(w in label for w in ("tbsp", "tsp", "cup")):  # "6 nuggets": ten of them
            return s, p.count / n, False
        if any(w in label for w in _HEAP):
            i = next((i for i, x in enumerate(labels) if not any(w in x for w in _HEAP)), None)
            if i is not None:
                n = _lead(labels[i])
                return all_[i], p.count / n if n > 1 else p.count, False
            if "cup" in label or "handful" in label:
                return None, 0, True  # "10 grapes", and only a cup is known
    return s, p.count, not p.counted and any(w in label for w in _HEAP)


def _lead(label: str) -> float:
    m = _LEAD.match(label)
    return float(m[1]) if m and not m[2] else 1


def _default(food: dict, prefer: int | None) -> dict | None:
    all_ = food.get("servings") or []
    if prefer and len(all_) >= prefer:
        return all_[prefer - 1]
    return science.serving_of(food, None)


def _from_food(food: dict, p: Piece, *, prefer: int | None = None, times: float = 1, source: str = "food") -> dict | None:
    name = food["name"]
    if recipes.is_recipe(food["id"]):
        if p.unit or not food["recipe"]["known"]:
            return None
        return _line(name, "1 serve", food["per100"], {"food_id": food["id"], "unit": "serving"}, count=p.count, step=0.5, source="recipe")
    if p.unit:
        grams, _ = science.grams_for(food, 1, p.unit, None)
        if grams is None:
            return None
        one = {k: float(food["per100"].get(k) or 0) * grams / 100 for k in ("kcal", "protein", "carbs", "fat", "fibre", "sodium")}
        step = 1 if p.unit == "oz" else 5 if p.count <= 30 else 10 if p.count <= 100 else 25
        return _line(name, p.unit, one, {"food_id": food["id"], "unit": p.unit}, count=p.count, step=step, source=source, per=p.unit)
    if p.into in ("cup", "tablespoon", "tbsp", "teaspoon", "tsp") and not any(w in s["label"] for s in food.get("servings") or [] for w in _IN[p.into]):
        unit = {"tablespoon": "tbsp", "teaspoon": "tsp"}.get(p.into, p.into)
        grams, label = science.grams_for(food, 1, unit, None)
        if grams is not None:
            return _line(name, f"1 {unit}", science.scale(food["per100"], grams), {"food_id": food["id"], "unit": unit}, count=p.count, step=_step(p.count), source=source)
    s, n, assumed = _serving(food, p, prefer)
    if n <= 0:
        return None
    if s is None:
        one, what, log = food["per100"], f"100 {'ml' if food.get('liquid') else 'g'}", {"food_id": food["id"], "unit": "serving"}
        assumed = True
    else:
        what = s["label"]
        one = science.scale(food["per100"], float(s["grams"]))
        log = {"food_id": food["id"], "unit": "serving", "serving_id": s["id"]}
    n *= times * p.size
    # Steps of a whole one, also when a serving is six of them.
    lead = _lead(what)
    step = 1 / lead if lead > 1 and p.counted and "tbsp" not in what else _step(n)
    return _line(name, what, one, log, count=n, step=round(step, 4), source=source, guess=False, why=f"counted as {_words(what, n)}" if assumed and s is not None else "")


def _words(label: str, n: float) -> str:
    m = _LEAD.match(label)
    if not m or m[2]:
        return label if n == 1 else f"{_n(n)} × {label}"
    return f"{_n(float(m[1]) * n)} {label[m.end():]}" + ("s" if float(m[1]) == 1 and n > 1 and not label.endswith("s") and " " not in label[m.end():] else "")


def _from_dish(d: dict, p: Piece) -> dict | None:
    size, why = p.size, d["why"]
    n = d["n"]
    if p.unit:
        k = p.count * (28.35 if p.unit == "oz" else 1) / d["grams"]
        return _line(d["name"], f"{_n(p.count)} {p.unit}", {x: v * k for x, v in n.items()}, {"name": d["name"], "grams": round(d["grams"] * k)}, source="dish", guess=True, why="worked out from its weight")
    if size != 1:
        n = {k: v * size for k, v in n.items()}
        why = f"a {p.size_word} one"
    return _line(
        d["name"], d["label"], n, {"name": d["name"], "grams": round(d["grams"] * size), "portion": d["label"], "why": why}, count=p.count, step=_step(p.count), source="dish", guess=True, why=why
    )


def _again(data: dict, ctx: ItemContext, words: str, p: Piece) -> dict | None:
    """Exactly this was in the diary before, and they gave it a number then."""
    if p.unit or p.into or p.size_word:
        return None
    since = (ctx.today - timedelta(days=60)).isoformat()
    for d in sorted((d for d in data["days"] if since <= d <= ctx.today.isoformat()), reverse=True):
        for e in reversed(data["days"][d]["entries"]):
            if e.get("meal_id") or e.get("food_ref") or match.plain(e["name"]) != words or not e["n"].get("kcal"):
                continue
            k = e.get("amount") or 1
            if e.get("unit") not in ("serving", None):
                k = 1
            when = "today" if d == ctx.today.isoformat() else f"on {A.date.fromisoformat(d):%a} {int(d[8:])} {A.date.fromisoformat(d):%b}"
            return _line(
                e["name"], e.get("serving_label") or "1 portion", science.scale_totals(e["n"], 1 / k), {"entry_id": e["id"], "per": k}, count=p.count, step=_step(p.count),
                source="again", guess=bool(e.get("estimate")), why=f"as you had it {when}",
            )
    return None


def _known(data: dict, ctx: ItemContext, said: str, known: dict[str, dict], history: Any, slot: str, *, strict: bool) -> dict | None:
    p = Piece(said)
    words = match.plain(p.rest)
    if not words:
        return None
    if (got := quick._part(said, data, history, slot, not strict)) is not None and got[0].meal is not None and not p.unit:
        m, k = got[0].meal, got[1]
        return _line(m["name"], "1 serve", science.total([{"n": i["n"]} for i in m["items"]]), {"meal": m["id"]}, count=k, step=0.5, source="meal", guess=any(i.get("estimate") for i in m["items"]))
    mine = [f for f in [*data["foods"], *known.values()] if match.plain(f["name"]) == words or match.plain(f"{f.get('brand', '')} {f['name']}") == words]
    for f in mine:
        if (got_line := _from_food(f, p)) is not None:
            return got_line
    if (again := _again(data, ctx, words, p)) is not None:
        return again
    if (a := aliases().get(words)) is not None and (got_line := _from_food(builtin_foods()[a[0]], p, prefer=a[1], times=a[2])) is not None:
        return got_line
    exact = next((f for f in builtin_foods().values() if words == match.plain(f["name"]) or words in [match.plain(x) for x in f["name"].split(" / ")]), None)
    if exact is not None and (got_line := _from_food(exact, p)) is not None:
        return got_line
    if (d := dishes().get(words)) is not None:
        return _from_dish(d, p)
    if strict:
        return None
    # The nearest thing by name, when all its words are there and it starts like it.
    pool = [*data["foods"], *known.values(), *builtin_foods().values()]
    w = match.words(p.rest)
    fits = []
    for f in pool:
        fw = match.words(f["name"])
        if fw and all(any(match.same_word(x, y) for y in fw) for x in w) and match.same_word(w[0], fw[0]):
            fits.append((len(fw), f))
    for _, f in sorted(fits, key=lambda x: x[0])[:1]:
        if (got_line := _from_food(f, p)) is not None:
            return got_line
    # A dish with a small spelling mistake: "lasagnia".
    near = [d for k, d in dishes().items() if len(k.split()) == len(w) and all(match.same_word(a, b) for a, b in zip(w, k.split()))]
    return _from_dish(near[0], p) if near and all(d is near[0] for d in near) else None


def unknown(said: str) -> dict:
    p = Piece(said)
    name = p.rest[:1].upper() + p.rest[1:]
    what = f"{_n(p.count)} {p.unit}" if p.unit else ""
    return {"name": name[:80], "what": what, "one": None, "count": 1 if p.unit else p.count, "step": _step(p.count), "log": None, "source": "unknown", "guess": True, "why": "", "said": said[:120]}


_BREAK = re.compile(r"\s*(,|;|\band\b|\bwith\b|\bplus\b|\+|&|\bthen\b)\s*")


def lines(text: str, data: dict, ctx: ItemContext, known: dict[str, dict], *, slot: str) -> list[dict]:
    bits = _BREAK.split(text)
    words, between = bits[::2], bits[1::2]
    history = match.times_logged(data)
    out: list[dict] = []
    i = 0
    while i < len(words) and len(out) < MOST_LINES:
        if not words[i].strip():
            i += 1
            continue
        got, j = None, i + 1
        for end in range(min(len(words), i + 3), i + 1, -1):  # "mac and cheese" is one thing
            if any(b in (",", ";", "+") for b in between[i : end - 1]):
                continue
            joined = " ".join(x for pair in zip(words[i:end], [*between[i : end - 1], ""]) for x in pair if x).strip()
            if (got := _known(data, ctx, joined, known, history, slot, strict=True)) is not None:
                j = end
                break
        if got is None:
            got = _known(data, ctx, words[i], known, history, slot, strict=False) or unknown(words[i])
            if out and got["log"] and _is_milk(got) and re.search(r"\b(?:coffee|tea|espresso)\b", out[-1]["name"].lower()):
                food = science.resolve_food(data, got["log"].get("food_id"))
                splash = next((s for s in (food or {}).get("servings", []) if s["label"] == "splash"), None)
                if splash:
                    got = _line(food["name"], "splash", science.scale(food["per100"], splash["grams"]), {**got["log"], "serving_id": splash["id"]}, source="food", why="a splash")
        out.append(got)
        i = j
    return out


def _is_milk(line: dict) -> bool:
    return str(line["log"].get("food_id") or "").startswith("b:") and "milk" in line["name"].lower() and line["what"] in ("1 cup", "1 glass")


# ------------------------------------------------------------- the whole box


def read(text: str, data: dict, ctx: ItemContext, known: dict[str, dict], *, just: str | None = None, shown: str | None = None) -> dict:
    """What the box makes of these words, to show before logging:

    * ``ask``: a question, for the assistant
    * ``foods``: ``lines`` for ``slot`` on ``date``
    * ``do``: something else done by rule (water, "same as yesterday", "only one egg")
    * ``which``: two saved meals it could be
    * ``says``: there's nothing to do, and why
    """
    s = quick.tidy(text)
    if not s:
        return {"kind": "none"}
    shown = quick.page_day(text, shown)
    got = quick.on_day(quick.read(text, data, ctx, loose=True, just=just), shown)
    day = lambda d: {"date": d, "day": A._on(ctx, d).strip()}  # noqa: E731
    if got is not None and got.choices:
        return {"kind": "which", "choices": [{"id": m["id"], "name": m["name"], "kcal": round(science.total([{"n": i["n"]} for i in m["items"]])["kcal"])} for m in got.choices[:4]], "then": got.then, "text": quick.ask_which(got.choices[:4], got.then.get("servings"))}
    if got is not None and got.says:
        return {"kind": "says", "text": got.says}
    if got is not None and any(a.action not in ("log_saved_meal", "log_usual") for a in got.acts):
        a = got.acts[0]
        return {"kind": "do", "text": _about(a, data, ctx), "fix": a.action in ("edit_entry", "change_logged")}
    if got is not None:
        out, where = [], got.acts[0].args
        slot = where.get("slot")
        for a in got.acts:
            if a.action == "log_usual":
                out += _usual_lines(data, ctx, a.args)
                continue
            m = next(m for m in data["meals"] if m["id"] == a.args["meal"])
            slot = slot or A.meal_slot(data, ctx, m)
            out.append(_line(m["name"], "1 serve", science.total([{"n": i["n"]} for i in m["items"]]), {"meal": m["id"]}, count=a.args.get("servings", 1), step=0.5, source="meal", guess=any(i.get("estimate") for i in m["items"])))
        return {"kind": "foods", "lines": out, "slot": slot or A._guess_slot(data, ctx), "time": where.get("time"), **day(where.get("date") or ctx.today.isoformat())}
    if s.endswith("?") or _QUESTION.match(re.sub(rf"^{quick._POLITE}", "", s)):
        return {"kind": "ask"}
    small = ctx.now.date() != ctx.today
    if m := re.match(rf"^{quick._POLITE}", s):
        s = s[m.end():]
    verb = re.match(rf"^(?:{quick._VERB}) (?:down )?", s)
    rest, w = quick._strip_end(s[verb.end():] if verb else s, ctx.today, small)
    if not verb and (verb := re.match(rf"^(?:{quick._VERB}) (?:down )?", rest)):
        rest = rest[verb.end():]
    if m := re.match(rf"^(?:for )?({quick._SLOT})(?:\s*:| was| i had)\s*", rest):  # "breakfast: two eggs"
        w.slot, rest = match.SLOT_WORDS[re.sub(r"^a ", "", m[1])], rest[m.end():]
    if not rest or len(rest.split()) > 60:
        return {"kind": "ask"} if rest else {"kind": "none"}
    slot = w.slot if w.slot and any(x["id"] == w.slot for x in A._slots(data)) else _slot_at(data, ctx, w.time)
    return {"kind": "foods", "lines": lines(rest, data, ctx, known, slot=slot), "slot": slot, "time": w.time, **day(w.day.isoformat() if w.day else shown or ctx.today.isoformat())}


def _slot_at(data: dict, ctx: ItemContext, hm: str | None) -> str:
    if not hm:
        return A._guess_slot(data, ctx)
    from dataclasses import replace

    return A._guess_slot(data, replace(ctx, now=ctx.now.replace(hour=int(hm[:2]), minute=int(hm[3:5]))))


def _usual_lines(data: dict, ctx: ItemContext, args: dict) -> list[dict]:
    from . import suggest

    es = suggest.habit(data, args["slot"], ctx.today) or []
    return [
        _line(e["name"], e.get("serving_label") or "1 portion", science.scale_totals(e["n"], 1 / (e.get("amount") or 1)), {"entry_id": e["id"], "per": e.get("amount") or 1}, count=(e.get("amount") or 1) * args.get("servings", 1), step=0.5 if (e.get("amount") or 1) <= 10 else 10, source="again", guess=bool(e.get("estimate")))
        for e in es
    ]


def _about(a: quick.Act, data: dict, ctx: ItemContext) -> str:
    if a.action == "log_water":
        return f"{_n(a.args['ml'])} ml of water{A._on(ctx, a.args['date']) if a.args.get('date') else ''}"
    if a.action == "copy_day":
        slots = [A._slot_name(data, x).lower() for x in a.args.get("slots") or []]
        return f"The same {' and '.join(slots) if slots else 'food'} as{A._on(ctx, a.args['from_date'])}, put in{A._on(ctx, a.args['to_date'])}"
    return "This changes what you just logged."


__all__ = ["lines", "read", "unknown"]
