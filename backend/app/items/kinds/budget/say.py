"""One line, typed or said, into a purchase: "lunch 14.50", "14.50 lunch
yesterday", "petrol 82.10 shell". No model: it's the same every time and it
never waits. The app reads the line the same way before it's sent
(``frontend/.../budget/say.ts``); ``tests/data/budget_say.json`` holds both
to the same answers."""
from __future__ import annotations

import re
from datetime import date, timedelta

from app.items.kinds.budget import kinds, logic

_NUM = r"\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:[.,]\d{1,2})?"
_AMOUNT = re.compile(rf"(?<![\w.,-])(\$|aud ?)?\s?({_NUM})(k)?(?![\w.,-]*\d)(?!-)\s*(dollars?|bucks|aud)?(?![\w%])", re.I)
_DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
_WEEKDAY = re.compile(r"\b(?:last |on |this )?(mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b", re.I)
_AGO = re.compile(r"\b(\d{1,2}|two|three|four|five|six) days ago\b", re.I)
_WORD_N = {"two": 2, "three": 3, "four": 4, "five": 5, "six": 6}
_MONTH = r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b"
# 5/12 · 24 dec, the 24th of december · dec 24 · the 24th
_DATE = re.compile(
    rf"\b(?:on )?(?:the )?(?<![\d.,$-])(?:(\d{{1,2}})/(\d{{1,2}})(?:/\d{{2,4}})?\b|(\d{{1,2}})(?:st|nd|rd|th)?(?: of)? {_MONTH}|{_MONTH} (\d{{1,2}})(?:st|nd|rd|th)?\b(?![.,]\d)|(\d{{1,2}})(?:st|nd|rd|th)\b)", re.I)
_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
_IN = re.compile(r"\b(refund(?:ed)?|got|received|sold|paid me|payday|salary|wages|cashback|money in|pay(?:cheque|check)?)\b", re.I)
_PAY = re.compile(r"\b(got paid|payday|salary|wages|my pay|pay(?:cheque|check))\b|^\s*pay\b", re.I)
_FILL = re.compile(r"\b(i|we|spent|paid|bought|got|received|for|at|on|from|the|a|an|some|my|of|just|was|cost|dollars?|bucks|today|and|add|to|budget|money in|refund(?:ed)?)\b", re.I)
_EDGE = re.compile(r"^(?:(?:i|we|spent|paid|bought|got|received|for|at|on|from|the|a|an|some|just|was|cost|dollars?|bucks|today|add|refund(?:ed)?)\b\s*)+|(?:\s*\b(?:for|at|on|from|the|a|was|cost|today|and|to|of)\b)+$", re.I)
_ASKS = re.compile(r"\?\s*$|^\s*(?:how|what|whats|what's|can|could|did|do|are|is|when|will|where|why|who|which|should|show|tell)\b", re.I)


def is_question(text: str) -> bool:
    return bool(_ASKS.search(text or ""))


def _day(text: str, today: date) -> tuple[date, str]:
    """(the day it names, the text without it)."""
    m = re.search(r"\byesterday\b", text, re.I)
    if m:
        return today - timedelta(days=1), text[: m.start()] + " " + text[m.end():]
    m = _AGO.search(text)
    if m:
        n = int(m[1]) if m[1].isdigit() else _WORD_N[m[1].lower()]
        return today - timedelta(days=n), text[: m.start()] + " " + text[m.end():]
    m = _DATE.search(text)
    if m:
        d, named = int(m[1] or m[3] or m[6] or m[7]), m[4] or m[5]
        mo = int(m[2]) if m[2] else _MONTHS.index(named[:3].lower()) + 1 if named else None
        for back in range(0, 13):
            y, mm = (today.year, today.month) if mo is None else (today.year, mo)
            if mo is None:
                i = y * 12 + mm - 1 - back
                y, mm = i // 12, i % 12 + 1
            else:
                y -= back
            try:
                got = date(y, mm, d)
            except ValueError:
                if mo is not None and back:
                    break
                continue
            if got <= today:
                return got, text[: m.start()] + " " + text[m.end():]
        return today, text
    m = _WEEKDAY.search(text)
    if m:
        w = next(i for i, n in enumerate(_DAYS) if n.startswith(m[1].lower()[:3]))
        back = (today.weekday() - w) % 7 or 7
        return today - timedelta(days=back), text[: m.start()] + " " + text[m.end():]
    return today, text


def _cents(num: str, k: str | None) -> int:
    s = num
    if re.fullmatch(r"\d+,\d{1,2}", s):
        s = s.replace(",", ".")
    c = logic.to_cents(s)
    return c * 1000 if k else c


def read_line(text: str, today: date, learned: dict[str, str] | None = None, known: set[str] | None = None) -> dict | None:
    """``{name, amount_cents (signed), date, kind}``, or None when it isn't a
    purchase (no amount, or a question)."""
    s = re.sub(r"\s+", " ", (text or "").strip())[:200]
    if not s or is_question(s):
        return None
    day, rest = _day(s, today)
    hits = [m for m in _AMOUNT.finditer(rest) if _cents(m[2], m[3]) > 0]
    if not hits:
        return None
    # "2 coffees 9.50": the one with a $ or cents, else the last.
    m = next((h for h in hits if h[1] or h[4]), None) or next((h for h in hits if "." in h[2] or "," in h[2]), None) or hits[-1]
    cents = _cents(m[2], m[3])
    words = rest[: m.start()] + " " + rest[m.end():]
    refund = bool(re.search(r"\brefund(ed)?\b", words, re.I))
    pay = bool(_PAY.search(words)) and not refund
    money_in = refund or pay or bool(_IN.search(words)) and not re.search(r"\bgot (?!paid)(?!.*\bfrom\b)", words, re.I)
    name = re.sub(r"\s+", " ", words).strip(" ,.;:-+=")
    prev = None
    while prev != name:
        prev = name
        name = _EDGE.sub("", name).strip(" ,.;:-+=")
    if pay and re.fullmatch(r"(got )?paid|pay|", name, re.I):
        name = "Pay"
    kind = "salary" if pay else None
    if kind is None:
        kind = logic.learned_for(learned or {}, name) if name else None
        if kind is None and not (money_in and not refund):
            kind = kinds.kind_of(name)
    if money_in and not refund and not pay:
        kind = "other_income"
    if known is not None and kind not in known:
        kind = None
    if not name:
        name = "Refund" if refund else "Money in" if money_in else dict((k, n) for k, n, _ in kinds.KINDS).get(kind or "", "Purchase")
    name = name[:1].upper() + name[1:]
    return {"name": name[:120], "amount_cents": cents if money_in else -cents, "date": day.isoformat(), "kind": kind}
