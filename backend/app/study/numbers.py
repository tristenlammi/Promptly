"""Numbers as people write them, worked out exactly.

Everything a learner's sum can be marked on is marked here: whole numbers,
fractions (``3/4``, ``1 3/4``, ``¾``), decimals with a point or a comma,
percentages, and a unit behind it. Values are exact fractions, so ``0.5``,
``0,5``, ``1/2``, ``2/4`` and ``50%`` are the same answer.

:func:`work_out` is the small safe calculator for the sum behind an answer
(``3/4 + 1/6``). There is no ``eval`` anywhere: it reads numbers, ``+ - * / ^``
and brackets, and refuses everything else, and anything that would take long.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from fractions import Fraction


class NotANumber(ValueError):
    """The text isn't one number this can read. The message is for the learner."""


MAX_TEXT = 200
#: Past this many digits something is being done that isn't schoolwork.
MAX_DIGITS = 60
MAX_POWER = 64

_VULGAR = {
    "½": "1/2", "⅓": "1/3", "⅔": "2/3", "¼": "1/4", "¾": "3/4", "⅕": "1/5", "⅖": "2/5", "⅗": "3/5", "⅘": "4/5", "⅙": "1/6", "⅚": "5/6",
    "⅐": "1/7", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8", "⅑": "1/9", "⅒": "1/10",
}

#: unit as written -> (what it measures, how many of that measure's base, the way it is shown)
_UNITS: dict[str, tuple[str, Fraction, str]] = {}


def _unit(measure: str, factor: str, *names: str) -> None:
    for n in names:
        _UNITS[n] = (measure, Fraction(factor), {"°c": "°C", "°f": "°F"}.get(names[0], names[0]))


_unit("length", "1/1000", "mm", "millimetre", "millimetres", "millimeter", "millimeters")
_unit("length", "1/100", "cm", "centimetre", "centimetres", "centimeter", "centimeters")
_unit("length", "1", "m", "metre", "metres", "meter", "meters")
_unit("length", "1000", "km", "kilometre", "kilometres", "kilometer", "kilometers")
_unit("inch", "1", "in", "inch", "inches", '"')
_unit("inch", "12", "ft", "foot", "feet")
_unit("inch", "36", "yd", "yard", "yards")
_unit("inch", "63360", "mi", "mile", "miles")
_unit("area", "1/1000000", "mm²", "mm2", "mm^2")
_unit("area", "1/10000", "cm²", "cm2", "cm^2", "square cm", "sq cm", "square centimetres", "square centimeters")
_unit("area", "1", "m²", "m2", "m^2", "square m", "sq m", "square metres", "square meters")
_unit("area", "1000000", "km²", "km2", "km^2", "square km")
_unit("volume", "1/1000000", "cm³", "cm3", "cm^3", "cubic cm", "cubic centimetres")
_unit("volume", "1", "m³", "m3", "m^3", "cubic m", "cubic metres")
_unit("volume", "1/1000000", "ml", "millilitre", "millilitres", "milliliter", "milliliters")
_unit("volume", "1/1000", "l", "litre", "litres", "liter", "liters")
_unit("mass", "1/1000", "mg", "milligram", "milligrams")
_unit("mass", "1", "g", "gram", "grams", "gramme", "grammes")
_unit("mass", "1000", "kg", "kilo", "kilos", "kilogram", "kilograms")
_unit("mass", "1000000", "t", "tonne", "tonnes")
_unit("time", "1", "s", "sec", "secs", "second", "seconds")
_unit("time", "60", "min", "mins", "minute", "minutes")
_unit("time", "3600", "h", "hr", "hrs", "hour", "hours")
_unit("time", "86400", "days", "day")
_unit("time", "604800", "weeks", "week")
_unit("speed", "5/18", "km/h", "kmh", "kph")
_unit("speed", "1", "m/s")
_unit("dollar", "1", "$", "dollar", "dollars", "aud", "usd", "a$")
_unit("dollar", "1/100", "c", "cent", "cents", "¢")
_unit("pound", "1", "£", "pound", "pounds", "gbp", "quid")
_unit("pound", "1/100", "p", "pence")
_unit("euro", "1", "€", "euro", "euros", "eur")
_unit("angle", "1", "°", "deg", "degree", "degrees")
_unit("temperature", "1", "°c", "celsius", "degrees c")
_unit("temperature_f", "1", "°f", "fahrenheit", "degrees f")

_FRONT = "$£€"
_NUM = r"\d+(?:[.,]\d+)*|[.,]\d+"
_BODY = re.compile(
    rf"^(?P<sign>[-+]?)\s*(?:(?P<whole>\d+)\s+(?:and\s+)?(?P<wn>\d+)\s*/\s*(?P<wd>\d+)|(?P<n>{_NUM})\s*/\s*(?P<d>{_NUM})|(?P<num>{_NUM}))(?P<rest>.*)$",
    re.S,
)


@dataclass(frozen=True)
class Answer:
    """What a learner wrote, as a number."""

    value: Fraction
    #: The unit as shown (``cm``), or "" for none.
    unit: str = ""
    #: ``whole`` | ``fraction`` | ``mixed`` | ``decimal`` | ``percent``
    form: str = "whole"
    #: The fraction's own top and bottom, as written (2/4 stays 2 and 4).
    top: int | None = None
    bottom: int | None = None
    #: ``1,234`` is one and a bit in some countries and over a thousand in
    #: others: the second reading, when there is one.
    or_else: Fraction | None = None

    @property
    def simplest(self) -> bool:
        """A fraction that can't be made simpler, or not a fraction."""
        return self.bottom is None or self.top is None or Fraction(self.top, self.bottom).denominator == self.bottom


def _decimal(raw: str) -> Fraction:
    """One number, with a comma or a point for the decimals and either (or a
    space) between thousands."""
    s = raw
    dots, commas = s.count("."), s.count(",")
    if dots and commas:
        # Whichever comes last is the decimal one; the other sits between thousands.
        last = "." if s.rfind(".") > s.rfind(",") else ","
        other = "," if last == "." else "."
        if s.count(last) > 1 or not re.fullmatch(rf"\d{{1,3}}(?:\{other}\d{{3}})+\{last}\d+", s):
            raise NotANumber("I can't read that number.")
        s = s.replace(other, "").replace(last, ".")
    elif commas > 1 or dots > 1:
        mark = "," if commas else "."
        if not re.fullmatch(rf"\d{{1,3}}(?:\{mark}\d{{3}})+", s):
            raise NotANumber("I can't read that number.")
        s = s.replace(mark, "")
    else:
        s = s.replace(",", ".")
    if len(s) > MAX_DIGITS:
        raise NotANumber("That number is too long.")
    return Fraction(s if not s.startswith(".") else "0" + s)


def _clean(text: str) -> str:
    s = str(text or "")
    if len(s) > MAX_TEXT:
        raise NotANumber("That's too long for a number.")
    for sign in "−–—‐‑":
        s = s.replace(sign, "-")
    s = s.replace("⁄", "/").replace("÷", "/").replace("\u00a0", " ").replace("\u202f", " ").replace("º", "°")
    # "1½" is one and a half
    s = re.sub(r"(\d)\s*([" + "".join(_VULGAR) + r"])", lambda m: f"{m.group(1)} {_VULGAR[m.group(2)]}", s)
    for ch, plain in _VULGAR.items():
        s = s.replace(ch, plain)
    # A space between thousands: "12 000"
    s = re.sub(r"(?<![\d/.,])(\d{1,3})((?: \d{3})+)(?![\d/])", lambda m: m.group(1) + m.group(2).replace(" ", ""), s)
    return s.strip()


def read(text: str) -> Answer:
    """The number in an answer. An ``x =`` or ``=`` before it and a full stop
    after it are fine; two numbers, or words, are not."""
    s = _clean(text)
    s = re.sub(r"^\s*(?:[a-z]\s*)?[=≈]\s*", "", s, flags=re.I)
    s = re.sub(r"[.!]\s*$", "", s).strip()
    front = ""
    m = re.match(rf"^([-+]?)\s*([{re.escape(_FRONT)}])\s*(.*)$", s, re.S)
    if m:
        front, s = m.group(2), m.group(1) + m.group(3)
    got = _BODY.match(s)
    if got is None:
        raise NotANumber("Type a number.")
    rest = " ".join(got.group("rest").lower().split())
    top = bottom = None
    if got.group("wd"):
        whole, wn, wd = int(got.group("whole")), int(got.group("wn")), int(got.group("wd"))
        if wd == 0:
            raise NotANumber("Nothing can be cut into 0 pieces.")
        if max(len(got.group(k)) for k in ("whole", "wn", "wd")) > MAX_DIGITS:
            raise NotANumber("That number is too long.")
        value, form, top, bottom = whole + Fraction(wn, wd), "mixed", wn, wd
    elif got.group("d"):
        n, d = _decimal(got.group("n")), _decimal(got.group("d"))
        if d == 0:
            raise NotANumber("Nothing can be cut into 0 pieces.")
        value, form = n / d, "fraction"
        if n.denominator == 1 and d.denominator == 1:
            top, bottom = int(n), int(d)
    else:
        raw = got.group("num")
        value = _decimal(raw)
        form = "decimal" if "." in raw or "," in raw else "whole"
    other = Fraction(re.sub(r"[.,]", "", got.group("num"))) if got.group("num") and re.fullmatch(r"[1-9]\d{0,2}[.,]\d{3}", got.group("num")) else None
    if got.group("sign") == "-":
        value, other = -value, -other if other is not None else None
        top = -top if top is not None and form == "fraction" else top
    if rest.startswith("%") or rest.startswith("percent") or rest.startswith("per cent"):
        rest = re.sub(r"^(?:%|percent|per cent)\s*", "", rest)
        value, form, other = value / 100, "percent", None
    unit = front
    if rest:
        rest = rest.strip()
        if rest in _UNITS:
            if front and _UNITS[rest][0] != _UNITS[front][0]:
                raise NotANumber("Give one unit.")
            unit = _UNITS[rest][2]
        elif re.search(r"\d", rest):
            raise NotANumber("Give one number.")
        elif not re.fullmatch(r"[^\W\d_]+(?: [^\W\d_]+){0,2}", rest):
            raise NotANumber("Type just the number.")
        # "5 bananas" is 5: what is being counted isn't a unit to check
    return Answer(value=value, unit=unit, form=form, top=top, bottom=bottom, or_else=other)


def known_unit(unit: str) -> str:
    """The unit as it is shown, "" when it isn't one this knows."""
    got = _UNITS.get(" ".join(str(unit or "").lower().split()))
    return got[2] if got else ""


# --------------------------------------------------------------- calculator

_TOKEN = re.compile(rf"\s*(?:({_NUM})|([-+*/^()×·:]))")


def work_out(expression: str) -> Fraction:
    """The exact value of a sum. Raises :class:`NotANumber` for anything that
    isn't one. A mixed number is written ``1 3/4``."""
    s = _clean(expression)
    s = re.sub(r"(?<![\d/.,^])(\d+) (\d+)\s*/\s*(\d+)", r"(\1+\2/\3)", s)
    s = s.replace("**", "^").replace("%", "/100")
    tokens: list[str | Fraction] = []
    at = 0
    while at < len(s):
        if s[at:].strip() == "":
            break
        m = _TOKEN.match(s, at)
        if m is None:
            raise NotANumber("not a sum")
        if m.group(1):
            tokens.append(_decimal(m.group(1)))
        else:
            tokens.append({"×": "*", "·": "*", ":": "/"}.get(m.group(2), m.group(2)))
        at = m.end()
    if not tokens or len(tokens) > 80:
        raise NotANumber("not a sum")
    pos = 0

    def peek() -> str | Fraction | None:
        return tokens[pos] if pos < len(tokens) else None

    def take() -> str | Fraction:
        nonlocal pos
        pos += 1
        return tokens[pos - 1]

    def small(v: Fraction) -> Fraction:
        if max(abs(v.numerator).bit_length(), v.denominator.bit_length()) > 400:
            raise NotANumber("too big")
        return v

    def total(depth: int) -> Fraction:
        v = product(depth)
        while peek() in ("+", "-"):
            v = small(v + product(depth)) if take() == "+" else small(v - product(depth))
        return v

    def product(depth: int) -> Fraction:
        v = signed(depth)
        while peek() in ("*", "/") or peek() == "(":
            if peek() == "(":
                v = small(v * signed(depth))  # 2(3+4)
                continue
            if take() == "*":
                v = small(v * signed(depth))
            else:
                d = signed(depth)
                if d == 0:
                    raise NotANumber("divided by zero")
                v = small(v / d)
        return v

    def signed(depth: int) -> Fraction:
        minus = False
        while peek() in ("+", "-"):
            minus ^= take() == "-"
        v = power(depth)
        return -v if minus else v

    def power(depth: int) -> Fraction:
        v = atom(depth)
        if peek() == "^":
            take()
            e = signed(depth + 1)
            if e.denominator != 1 or abs(e) > MAX_POWER or (v == 0 and e < 0):
                raise NotANumber("that power")
            v = small(v ** int(e))
        return v

    def atom(depth: int) -> Fraction:
        if depth > 24:
            raise NotANumber("too deep")
        t = take() if peek() is not None else None
        if isinstance(t, Fraction):
            return t
        if t == "(":
            v = total(depth + 1)
            if peek() != ")":
                raise NotANumber("brackets")
            take()
            return v
        raise NotANumber("not a sum")

    out = total(0)
    if pos != len(tokens):
        raise NotANumber("not a sum")
    return out


# ------------------------------------------------------------------ marking


def show(value: Fraction, form: str = "") -> str:
    """The value the way people write it: whole, a decimal that ends, else a fraction."""
    if value.denominator == 1:
        return str(value.numerator)
    if form == "percent":
        return show(value * 100) + "%"
    if form == "mixed" and abs(value) > 1:
        whole = int(value)
        part = abs(value - whole)
        return f"{whole} {part.numerator}/{part.denominator}"
    if form != "fraction":
        d = value.denominator
        while d % 2 == 0:
            d //= 2
        while d % 5 == 0:
            d //= 5
        if d == 1 and value.denominator <= 10_000:
            text = f"{float(value):.6f}".rstrip("0").rstrip(".")
            return text
    return f"{value.numerator}/{value.denominator}"


@dataclass(frozen=True)
class Marked:
    outcome: str  # correct | partial | wrong
    #: What's off, in a sentence for the learner ("" when it's right).
    nudge: str = ""


def mark(answer: Answer, want: Fraction, *, unit: str = "", within: Fraction = Fraction(0), simplest: bool = False) -> Marked:
    """An answer against the right value. ``unit``: what it should be in;
    another unit of the same measure is right when it comes to the same.
    ``within``: how far off still counts (a rounded or measured answer).
    ``simplest``: the question asked for the simplest form."""
    if answer.or_else is not None:
        plain = Answer(value=answer.or_else, unit=answer.unit, form="whole")
        if mark(plain, want, unit=unit, within=within).outcome == "correct":
            return Marked("correct")
    value = answer.value
    if unit and answer.unit and answer.unit != unit:
        a, b = _UNITS[answer.unit.lower()], _UNITS[unit.lower()]
        if a[0] != b[0]:
            same = abs(value - want) <= within
            return Marked("partial" if same else "wrong", f"The question asks for {unit}, not {answer.unit}.")
        value = value * a[1] / b[1]
        if abs(value - want) > within and abs(answer.value - want) <= within:
            return Marked("partial", f"The number fits {unit}, but you wrote {answer.unit}.")
    if abs(value - want) <= within:
        if unit and not answer.unit:
            return Marked("correct", "")  # said in the feedback, never held against them
        if simplest and not answer.simplest:
            return Marked("partial", "That's the right amount. Can it be written with smaller numbers?")
        return Marked("correct")
    return Marked("wrong", _off(answer, value, want))


def _off(answer: Answer, value: Fraction, want: Fraction) -> str:
    """What is off about a wrong number, without giving the right one away."""
    if want != 0 and value == -want:
        return "The size is right. Look at the plus or minus sign."
    if want != 0 and value == 1 / want:
        return "Top and bottom have changed places."
    if want != 0 and value != 0:
        ratio = value / want
        for p in (10, 100, 1000):
            if ratio == p or ratio == Fraction(1, p):
                return "The digits are right. Look at where the point goes."
    if answer.bottom is not None and want.denominator != 1:
        if Fraction(answer.bottom) % want.denominator == 0:
            return "The pieces are the right size. Count how many there are again."
    if abs(value - want) <= max(abs(want) / 10, Fraction(1)) and value.denominator == 1 and want.denominator == 1:
        return "Very close. Go through the last step once more."
    return "That's a bit too much. Before you work it out: about how big will it be?" if value > want else "That's a bit too little. Before you work it out: about how big will it be?"


_COUNT = {w: i for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split())}
_PART = {"half": 2, "third": 3, "quarter": 4, "fourth": 4, "fifth": 5, "sixth": 6, "seventh": 7, "eighth": 8, "ninth": 9, "tenth": 10, "eleventh": 11, "twelfth": 12}
_SAID = re.compile(rf"\b({'|'.join(_COUNT)}|an?)[ -]({'|'.join(_PART)})(?:s|es)?\b|\bhalves\b", re.I)
_SPOTTED = re.compile(rf"(?<![\w.,/])-?(?:\d+ \d+/\d+|(?:{_NUM})\s*/\s*(?:{_NUM})|{_NUM})%?(?![\w/])")


def values_in(text: str) -> set[Fraction]:
    """Every number a text mentions, however it is written ("three quarters" too)."""
    s = _clean(str(text or "")[:6000])
    out: set[Fraction] = set()
    for m in _SAID.finditer(s):
        if m.group(1):
            out.add(Fraction(_COUNT.get(m.group(1).lower(), 1), _PART[m.group(2).lower()]))
    out |= {Fraction(n) for w, n in _COUNT.items() if n > 2 and re.search(rf"\b{w}\b(?![ -](?:{'|'.join(_PART)}))", s, re.I)}
    for m in _SPOTTED.finditer(s):
        try:
            out.add(work_out(m.group(0)))
        except NotANumber:
            pass
    return out


def tells(text: str, value: Fraction, question: str = "") -> bool:
    """Whether a text says this value, when the question itself doesn't."""
    return value in values_in(text) and value not in values_in(question)


__all__ = ["Answer", "Marked", "NotANumber", "known_unit", "mark", "read", "show", "tells", "values_in", "work_out"]
