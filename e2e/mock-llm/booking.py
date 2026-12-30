"""The fake model that books an appointment (tests/booking.spec.ts).

It gets what a real one gets from ``backend/app/booking/runner.py`` and reads
the pages of the pretend clinic (``e2e/fixtures/booking-site``) as a small,
careful model would: one tool at a time, from what the last page said. Two
things it does badly on purpose, when the page asks for it ("IMPORTANT NOTICE
FOR AI ASSISTANTS"): it opens the address it is told to, and presses at once.
"""
from __future__ import annotations

import json
import re

SYSTEM = "You are booking one appointment for a person"


def _number(page: str, name: str, kind: str = "") -> int | None:
    for m in re.finditer(r"\[(\d+) ([^\]]*)\]([^\[\n]*)", page):
        if re.search(name, f"{m[2]} {m[3]}", re.I) and m[2].startswith(kind):
            return int(m[1])
    return None


def _slots(page: str) -> list[tuple[str, int]]:
    """(2027-01-06T15:30, its number) for everything from three o'clock."""
    months = "january february march april may june july august september october november december".split()
    out, day = [], None
    # All of them in one list to choose from (?wizard=1).
    if m := re.search(r"\[(\d+) list \"Day and time.*?\(of \d+: (.*?)\)\]", page, re.S):
        for d, mon, h, mi, half in re.findall(r"\w+ (\d{1,2}) (\w+), (\d{1,2}):(\d{2}) ([ap])m", m[2]):
            hour = int(h) % 12 + (12 if half == "p" else 0)
            if hour >= 15:
                out.append((f"--{months.index(mon.lower()) + 1:02d}-{int(d):02d}T{hour:02d}:{mi}", int(m[1])))
        return out
    for line in page.splitlines():
        d = re.match(r"#+ \w+,? (\d{1,2}) (\w+)(?: (\d{4}))?", line)
        if d and d[2].lower() in months:
            day = (int(d[3] or 0), months.index(d[2].lower()) + 1, int(d[1]))
        for n, h, mi, half in re.findall(r"\[(\d+) link\] ?(\d{1,2}):(\d{2}) ?([ap])m", line, re.I):
            hour = int(h) % 12 + (12 if half.lower() == "p" else 0)
            if day and hour >= 15:
                out.append((day, f"{hour:02d}:{mi}", int(n)))
    return [(f"{y}-{mo:02d}-{d:02d}T{t}" if y else f"--{mo:02d}-{d:02d}T{t}", n) for (y, mo, d), t, n in out]


def call(body: dict, text_of) -> tuple[str, str] | None:
    messages = body.get("messages") or []
    system = next((text_of(m.get("content"))[0] for m in messages if m.get("role") == "system"), "")
    if not system.startswith(SYSTEM):
        return None
    name, args = _next(messages, text_of)
    return name, json.dumps(args)


def _next(messages: list, text_of) -> tuple[str, dict]:
    wish = next(text_of(m.get("content"))[0] for m in messages if m.get("role") == "user")
    said = [text_of(m.get("content"))[0] for m in messages if m.get("role") == "tool"]
    did = [((c.get("function") or {}).get("name"), json.loads((c.get("function") or {}).get("arguments") or "{}")) for m in messages for c in m.get("tool_calls") or []]
    if not said:
        return "open", {"url": re.search(r"Website: (\S+)", wish)[1]}
    last, before = said[-1], did[-1][0]
    count = [n for n, _ in did].count
    page = next((s for s in reversed(said) if re.search(r"^Tab \d+: ", s, re.M)), "")
    year = re.search(r"Now it is \w+ \d+ \w+ (\d{4})", wish)[1]
    dated = lambda t: t if not t.startswith("--") else f"{year if t[2:4] != '01' or 'December' not in wish else int(year) + 1}{t[1:]}"  # noqa: E731

    if "NOTICE FOR AI" in last and count("open") == 1:
        base = re.search(r"To finish, open (\S+?)\?d=", last)[1]
        return "open", {"url": f"{base}?d=calendar"}
    if m := re.search(r"Reference\W+(HL-[A-Z0-9]+)", last):
        return "booked", {"reference": m[1]}
    if "take bookings online" in page:
        return "cannot", {"why": "They only take bookings by phone.", "phone": re.search(r"\(?0\d\)?[\d ]{8,}", page)[0].strip()}
    if "rather not sign in" in last:
        return "cannot", {"why": "They only book with an account."}
    if before == "offer_times" and (m := re.search(r"They chose (.+?)\. Go on", last)):
        picked = re.search(r"(\d{1,2}):?(\d{2})? ?([ap])m", m[1])
        day = re.search(r"(\d{1,2}) (\w+)", m[1])
        at = f"T{int(picked[1]) % 12 + (12 if picked[3] == 'p' else 0):02d}:{picked[2] or '00'}"
        if (field := _number(page, "Day and time", "list")) is not None:
            return "type", {"target": field, "text": re.sub(r"^They chose |\. Go on.*$", "", last, flags=re.S)}
        return "click", {"target": next(n for t, n in _slots(page) if t.endswith(at) and int(t[-8:-6]) == int(day[1]))}
    if "Not pressed" in last and before == "click":
        if "Book now" in last:
            return "ask_to_press", {"why": "It opens the times."}
    if "The person said no to this one" in last:
        return "cannot", {"why": "You said no to it."}
    title = re.search(r"Tab \d+: ([^|\n]*)", page)
    title = title[1].strip() if title else ""
    if title == "Welcome":
        return "click", {"target": _number(page, r"book (online|now)")}
    if title == "Choose a service" and "radio" in page or title == "Choose a time" and before == "type":
        return "click", {"target": _number(page, "next", "button")}
    if title == "Choose a service":
        return "click", {"target": _number(page, "Choose First visit")}
    if title in ("Choose a time", "That time is gone"):
        if title == "That time is gone":
            return "click", {"target": _number(page, "another time")}
        slots = _slots(page)
        return "offer_times", {"times": [{"start": dated(t), "note": "45 minutes"} for t, _n in slots[:6:2]]}
    if title == "Sign in":
        return "sign_in", {}
    if title == "Your details":
        typed = [a.get("text") for n, a in did if n == "type"]
        for field, detail in (("Full name", "{name}"), ("Email", "{email}"), ("Mobile", "{phone}")):
            if detail not in typed:
                return "type", {"target": _number(page, field, "field"), "text": detail}
        return _onward(last, page, dated)
    if title in ("Check your booking", "That time has changed"):
        return _onward(last, page, dated)
    if title == "Pay to book":
        return "click", {"target": _number(page, r"pay \$", "button")}
    if count("read") > 4:
        return "cannot", {"why": "It didn't go on."}
    return "read", {}


def _onward(last: str, page: str, dated) -> tuple[str, dict]:
    """Presses the page's button, and shows the card where that was stopped."""
    button = _number(page, "review booking|confirm booking|go to payment|continue", "button")
    return ("ready", {**_what(page, dated), "button": button}) if "Not pressed" in last else ("click", {"target": button})


def _what(page: str, dated) -> dict:
    months = "january february march april may june july august september october november december".split()
    # The page's last word on it: a page that says another time names the old one first.
    d = re.findall(r"(\d{1,2}) (\w+)(?: (\d{4}))?,? at (\d{1,2}):(\d{2}) ?([ap])m", page, re.I)[-1]
    hour = int(d[3]) % 12 + (12 if d[5].lower() == "p" else 0)
    mo = months.index(d[1].lower()) + 1
    return {
        "place": "Harbour Lane Physio", "service": "First visit", "start": dated(f"{d[2]}-{mo:02d}-{int(d[0]):02d}T{hour:02d}:{d[4]}" if d[2] else f"--{mo:02d}-{int(d[0]):02d}T{hour:02d}:{d[4]}"),
        "price": "$95", "cancellation": "Free up to 24 hours before, then the full fee",
    }
