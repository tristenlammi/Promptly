"""A pretend computer with a pretend clinic in it, for the booking tests.

``Pc`` is the app's end of the line (``test_computer_models.Computer``) with
hands: it answers ``hand`` frames from :class:`Site`, does nothing with the same
id twice, and stops at a button that books unless it is allowed by its name,
as the real one does (docs/booking-plan.md).
"""
from __future__ import annotations

import base64
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from .test_computer_models import Computer

SYDNEY = ZoneInfo("Australia/Sydney")
JPEG = b"\xff\xd8\xff\xe0" + b"picture" * 20
ME = {"name": "Alex Winters", "email": "alex.winters@home.test", "phone": "0400 123 987"}


def soon(days: int = 8, hour: int = 15, minute: int = 30) -> datetime:
    at = (datetime.now(SYDNEY) + timedelta(days=days)).replace(hour=hour, minute=minute, second=0, microsecond=0)
    return at


class Site:
    """``pages``: name -> (address, title, text, {number: (label, what it does)}).
    What it does: a page's name, or ``("ask", why, page after it, more)``; ``more``
    as words is what the page asks in a window of its own once it is pressed."""

    def __init__(self, at: datetime | None = None, *, host: str = "harbour.test", price: str = "$95") -> None:
        self.at = at or soon()
        self.host = host
        self.price = price
        when = f"{self.at:%A} {self.at.day} {self.at:%B} at {self.at:%I:%M %p}".replace(" 0", " ").lower()
        self.when = when
        self.open_page: str | None = None
        self.typed: dict[int, str] = {}
        self.steps: list[dict[str, Any]] = []
        self.booked = 0
        self.ticked: set[int] = set()  # boxes: a button that does ``("box", required)``
        self.fail: dict[str, str] = {}
        self.pages: dict[str, tuple[str, str, str, dict[int, tuple[str, Any]]]] = {
            "home": ("/", "Harbour Physio", "Physiotherapy by the water. Phone 02 5550 0142.", {1: ("See times", ("ask", "confirm", "times", {"step": True}))}),
            "times": ("/times", "Choose a time", f"Initial consultation, {price}. Free: {when}.", {2: (when, "details")}),
            "details": ("/details", "Your details", f"Initial consultation, {when}.", {3: ("Full name", "field"), 4: ("Email", "field"), 5: ("Mobile", "field"), 6: ("Continue", ("ask", "confirm", "review", {}))}),
            "review": ("/review", "Check your booking", f"Initial consultation, {when}. Price {price}. Free to cancel up to 24 hours before.", {7: ("Confirm booking", ("ask", "confirm", "done", {}))}),
            "done": ("/done", "You're booked in", f"Thank you. We have sent a message. Reference HL-4F2A9C. {when}.", {}),
        }

    def url(self) -> str:
        return f"https://{self.host}{self.pages[self.open_page][0]}"

    def text(self) -> str:
        _u, title, words, buttons = self.pages[self.open_page]
        boxes = {n: to[1] for n, (_l, to) in buttons.items() if isinstance(to, tuple) and to[0] == "box"}
        rows = [f'[{n} checkbox "{buttons[n][0]}"{", required" if must else ""}: {"on" if n in self.ticked else "off"}] {buttons[n][0]}' for n, must in boxes.items()]
        rows += [f"[{n} {'field' if to == 'field' else 'button'}] {label}{f': {self.typed[n]}' if n in self.typed else ''}" for n, (label, to) in buttons.items() if n not in boxes]
        return "\n".join([f"Tab 1: {title}", self.url(), words, *rows])

    def goes(self, to: str) -> None:
        self.open_page = to
        if to == "done":
            self.booked += 1

    def do(self, m: dict[str, Any]) -> dict[str, Any]:
        tool, args, allowed = m["tool"], m["args"], m.get("allowed")
        self.steps.append(m)
        if tool in self.fail:
            return {"ok": False, "error": self.fail.pop(tool)}
        if tool == "open":
            self.open_page = "home"
            return {"ok": True, "text": self.text()}
        if self.open_page is None:
            return {"ok": False, "error": "Nothing is open yet. Open a page first."}
        if tool == "look":
            return {"ok": True, "text": "", "image": "data:image/jpeg;base64," + base64.b64encode(JPEG).decode()}
        if tool == "type":
            self.typed[args["target"]] = "(filled in)" if args.get("private") else args["text"]
            return {"ok": True, "text": f"Done. Still {self.url()}. The field has it."}
        if tool == "click":
            label, to = self.pages[self.open_page][3].get(args["target"], (None, None))
            if label is None:
                return {"ok": False, "error": "That number isn't on the page."}
            if isinstance(to, tuple) and to[0] == "box":
                if "agree" in label and allowed != label:
                    return {"ok": True, "text": "", "ask": {"why": "confirm", "label": label, "host": self.host, "url": self.url(), "title": "x", "tab": 1}}
                self.ticked.add(args["target"])
                return {"ok": True, "text": f'Done. Clicked "{label}".'}
            if any(isinstance(d, tuple) and d[0] == "box" and d[1] and n not in self.ticked for n, (_l, d) in self.pages[self.open_page][3].items()):
                return {"ok": True, "text": f"Done. Still {self.url()}. Nothing on the page changed."} if allowed else {"ok": True, "text": "", "ask": {"why": "confirm", "label": label, "host": self.host, "url": self.url(), "title": "x", "tab": 1}}
            if isinstance(to, tuple):
                _ask, why, after, more = to
                if isinstance(more, str) and allowed == label and why == "confirm":
                    # The page asks in a small window of its own, and nobody is there.
                    return {"ok": True, "text": f"Done. Still {self.url()}. Nothing on the page changed.", "ask": {"why": "confirm", "label": more, "host": self.host, "url": self.url(), "title": "x", "tab": 1}}
                if why == "confirm" and isinstance(more, str) and allowed == more:
                    allowed = label
                if why != "confirm" or allowed != label:
                    more = {} if isinstance(more, str) else more
                    return {"ok": True, "text": "", "ask": {"why": why, "label": label, "host": self.host, "url": self.url(), "title": "x", "tab": 1, **more}}
                to = after
            self.goes(to)
            return {"ok": True, "text": f'Done. Clicked "{label}".\n{self.text()}'}
        return {"ok": True, "text": self.text()}


class Pc(Computer):
    def __init__(self, site: Site | None = None, *, hands: bool = True) -> None:
        super().__init__()
        self.site = site or Site()
        self.on = hands
        self.did: dict[str, dict[str, Any]] = {}
        self.deaf: bool | str = False  # does the step, and its answer is lost; "allowed": only of a press
        self.shows = 0
        self.shown_for: list[tuple[str, bool]] = []  # what it said, and whether only to look on
        self.watched = 0
        self.hidden = 0
        self.view: bytes | None = JPEG
        self.ended: list[str] = []

    def say(self, msg):
        super().say(msg)
        if msg["t"] == "models" and self.on:
            super().say({"t": "hands", "on": True, "v": 1})

    async def send_text(self, raw):
        import json

        m = json.loads(raw)
        if m["t"] == "hand":
            self.got.append(m)
            if m["id"] not in self.did:
                self.did[m["id"]] = self.site.do(m)
            if not (self.deaf is True or (self.deaf and m.get("allowed"))):
                self.say({"t": "handed", "id": m["id"], **self.did[m["id"]]})
        elif m["t"] == "hand_watch":
            self.watched += 1
            image = {} if self.view is None else {"image": "data:image/jpeg;base64," + base64.b64encode(self.view + str(self.watched).encode()).decode()}
            self.say({"t": "hand_view", "run": m["run"], **image})
        elif m["t"] in ("hand_show", "hand_hide", "hand_end"):
            self.got.append(m)
            if m["t"] == "hand_hide":
                self.hidden += 1
            if m["t"] == "hand_show":
                self.shown_for.append((m.get("why", ""), m.get("watch", False)))
            self.shows += m["t"] == "hand_show"
            if m["t"] == "hand_end":
                self.ended.append(m["run"])
        else:
            await super().send_text(raw)


def t(tool: str, **args: Any) -> dict[str, Any]:
    return {"tool": tool, "args": args}


def script(site: Site, *, last: list[Any] | None = None, **ready: Any) -> list[Any]:
    """What a good model does at the clinic."""
    return [
        t("open", url="https://harbour.test/"),
        t("click", target=1),
        t("click", target=2),
        t("type", target=3, text="{name}"),
        t("type", target=4, text="{email}"),
        t("type", target=5, text="{phone}"),
        t("ready", **{"place": "Harbour Physio", "service": "Initial consultation", "start": site.at.strftime("%Y-%m-%dT%H:%M"), "price": site.price, "cancellation": "Free to cancel up to 24 hours before", "button": 6, **ready}),
        *(last if last is not None else [t("click", target=7), t("booked", reference="HL-4F2A9C")]),
    ]
