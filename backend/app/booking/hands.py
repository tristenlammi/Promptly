"""What does the steps of a booking on a website: "hands".

The runner talks to :class:`Hands` and nothing else, so a browser on the server
can be a second kind one day. The one there is now is :class:`Computer`: the
person's own Promptly for Windows, over the line it keeps open
(``computer_models/link.py``). The frames are in ``docs/booking-plan.md``::

    pc  -> {"t":"hands","on":bool,"v":1}
    srv -> {"t":"hand","id","run","tool","args","allowed"?}
    pc  -> {"t":"handed","id","ok":true,"text"?,"image"?,"ask"?} | {"t":"handed","id","ok":false,"error"}
    srv -> {"t":"hand_show","run","why"?}
    pc  -> {"t":"hand_done","run"}
    srv -> {"t":"hand_end","run"}

A line that is lost doesn't end a booking: the computer keeps its pages for half
an hour and never does a step with the same id twice, so a step whose answer was
not heard is simply sent again on the next line. What a computer says is cut to
size here and only ever reaches the booking of its own owner.
"""
from __future__ import annotations

import abc
import asyncio
import base64
import binascii
import logging
import re
import uuid
from dataclasses import dataclass
from typing import Any

from app.computer_models import link

logger = logging.getLogger("promptly.booking")

ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
#: Everything a step can be. The computer refuses the rest too.
TOOLS = frozenset({"open", "read", "look", "click", "type", "scroll", "back", "wait", "close", "tabs", "again", "sign_in"})
WHY = frozenset({"confirm", "sign_in", "login", "unlock", "pay", "human", "download", "app", "file", "address", "other"})
TEXT_MAX = 60_000
IMAGE_MAX = 350 * 1024
MOST_LOGINS = 20
#: How long one step may take. While the window is in front of the person the
#: steps wait for them there.
STEP_S = 120.0
SHOWN_S = 900.0
#: How long a booking waits for a computer that went away.
AWAY_S = 600.0


class Away(Exception):
    """The computer went away and didn't come back in time."""


class Refused(Exception):
    """The computer couldn't do that, in its own plain words."""


class TooLong(Refused):
    """No answer in time. The step may still be done: it waits for as long as the
    person has the window. So it never counts as not done."""


@dataclass
class Said:
    text: str = ""
    #: The page as a JPEG. For the person's card; kept in memory only.
    image: bytes | None = None
    #: It stopped at something that is the person's to say.
    ask: dict[str, Any] | None = None


class Hands(abc.ABC):
    """Does one step at a time, for one booking."""

    name: str = ""
    #: The window is in front of the person.
    shown: bool = False

    @abc.abstractmethod
    async def do(self, tool: str, args: dict[str, Any], *, allowed: str | None = None) -> Said: ...

    @abc.abstractmethod
    async def show(self, why: str = "") -> bool: ...

    @abc.abstractmethod
    async def end(self) -> None: ...

    @abc.abstractmethod
    def here(self) -> bool: ...


# ------------------------------------------------------------------ what comes in


def _line(v: Any, most: int) -> str:
    return " ".join(v.split())[:most] if isinstance(v, str) else ""


def _image(v: Any) -> bytes | None:
    if not isinstance(v, str) or not v.startswith("data:image/jpeg;base64,") or len(v) > IMAGE_MAX * 4 // 3 + 64:
        return None
    try:
        raw = base64.b64decode(v.split(",", 1)[1], validate=True)
    except (binascii.Error, ValueError):
        return None
    return raw if raw[:3] == b"\xff\xd8\xff" else None


def clean_ask(v: Any) -> dict[str, Any] | None:
    """Only the fields we know, at sizes we choose."""
    if not isinstance(v, dict):
        return None
    why = v.get("why") if v.get("why") in WHY else "other"
    out: dict[str, Any] = {
        "why": why,
        "label": _line(v.get("label"), 200),
        "host": _line(v.get("host"), 200).lower(),
        "url": _line(v.get("url"), 600),
        "title": _line(v.get("title"), 200),
        "tab": v["tab"] if isinstance(v.get("tab"), int) and not isinstance(v.get("tab"), bool) else None,
        "step": v.get("step") is True and why == "confirm",
    }
    if why == "login":
        rows = v.get("logins") if isinstance(v.get("logins"), list) else []
        out["logins"] = [
            {"id": r["id"], "title": _line(r.get("title"), 80), "name": _line(r.get("name"), 120)}
            for r in rows[:MOST_LOGINS]
            if isinstance(r, dict) and isinstance(r.get("id"), str) and ID.match(r["id"])
        ]
    return out


# ------------------------------------------------------------------ the person's computer

#: Steps whose answer hasn't come: ``(the computer, the frame, where the answer goes)``.
_open: dict[str, tuple[uuid.UUID, dict[str, Any], asyncio.Future]] = {}
#: Set whenever a computer with hands comes or goes.
_moved = asyncio.Event()


def reset() -> None:
    """Tests."""
    global _moved
    _open.clear()
    _moved = asyncio.Event()


def ready(user_id: uuid.UUID) -> list[link.Line]:
    """This person's computers that are on and may book."""
    return [line for line in link.of(user_id) if line.hands]


def _stir() -> None:
    global _moved
    _moved.set()
    _moved = asyncio.Event()


async def wait_ready(user_id: uuid.UUID, timeout_s: float) -> link.Line | None:
    """The first computer that may book, now or as soon as there is one."""
    until = asyncio.get_running_loop().time() + timeout_s
    while not (lines := ready(user_id)):
        left = until - asyncio.get_running_loop().time()
        if left <= 0:
            return None
        try:
            await asyncio.wait_for(_moved.wait(), timeout=left)
        except asyncio.TimeoutError:
            return None
    return lines[0]


class Computer(Hands):
    def __init__(self, *, user_id: uuid.UUID, link_id: uuid.UUID, name: str) -> None:
        self.user_id = user_id
        self.link_id = link_id
        self.name = name
        # The computer's name for this booking. A new one each time it starts.
        self.run = uuid.uuid4().hex
        self.shown = False
        self.began = False

    def _there(self) -> link.Line | None:
        line = link.online(self.link_id)
        # By its owner as well as by its id: never anybody else's computer.
        return line if line is not None and line.user_id == self.user_id and line.hands else None

    def here(self) -> bool:
        return self._there() is not None

    async def do(self, tool: str, args: dict[str, Any], *, allowed: str | None = None) -> Said:
        if tool not in TOOLS:
            raise Refused("That can't be done on a page.")
        msg: dict[str, Any] = {"t": "hand", "id": uuid.uuid4().hex, "run": self.run, "tool": tool, "args": args}
        if allowed is not None:
            msg["allowed"] = allowed
        answer: asyncio.Future = asyncio.get_running_loop().create_future()
        _open[msg["id"]] = (self.link_id, msg, answer)
        loop = asyncio.get_running_loop()
        gone_since: float | None = None
        sent_on: link.Line | None = None
        left = SHOWN_S if self.shown else STEP_S
        try:
            while True:
                line = self._there()
                if line is None:
                    gone_since = gone_since or loop.time()
                    if loop.time() - gone_since > AWAY_S:
                        raise Away()
                elif line is not sent_on:
                    # The first time, or the line is a new one: the computer
                    # knows by the id whether it has done this already.
                    gone_since = None
                    sent_on = line
                    self.began = True
                    try:
                        await line.send(msg)
                    except Exception:  # noqa: BLE001 - a dead line; the next one gets it
                        logger.info("a step didn't get through to a computer")
                began = loop.time()
                moved = asyncio.ensure_future(_moved.wait())
                try:
                    await asyncio.wait({answer, moved}, timeout=min(left, 5.0) if line is not None else 5.0, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    moved.cancel()
                if answer.done():
                    return self._said(answer.result())
                if self._there() is not None:
                    left -= loop.time() - began
                    if left <= 0:
                        raise TooLong("The computer took too long over that, and may still do it. Read the page to see where it is.")
        finally:
            _open.pop(msg["id"], None)

    def _said(self, m: dict[str, Any]) -> Said:
        # A step waits while the person has the window, so an answer means they are done with it.
        self.shown = False
        if m.get("ok") is not True:
            raise Refused(_line(m.get("error"), 600) or "The computer couldn't do that.")
        text = m.get("text") if isinstance(m.get("text"), str) else ""
        return Said(text=text[:TEXT_MAX], image=_image(m.get("image")), ask=clean_ask(m.get("ask")))

    async def show(self, why: str = "") -> bool:
        line = self._there()
        if line is None or not self.began:
            return False
        try:
            await line.send({"t": "hand_show", "run": self.run, **({"why": why[:300]} if why else {})})
        except Exception:  # noqa: BLE001
            return False
        self.shown = True
        return True

    async def end(self) -> None:
        line = self._there()
        if line is not None and self.began:
            try:
                await line.send({"t": "hand_end", "run": self.run})
            except Exception:  # noqa: BLE001 - it closes them by itself after half an hour
                pass


async def heard(line: link.Line, msg: dict[str, Any]) -> None:
    """A booking frame from a computer (``link._heard``)."""
    t = msg.get("t")
    if t == "hands":
        on = msg.get("on") is True and isinstance(msg.get("v"), int) and msg["v"] >= 1
        if on != line.hands:
            line.hands = on
            _stir()
    elif t == "handed":
        known = _open.get(str(msg.get("id")))
        # Only from the computer that was asked.
        if known is not None and known[0] == line.link_id and not known[2].done():
            known[2].set_result(msg)
    elif t == "hand_done":
        run = msg.get("run")
        if isinstance(run, str) and ID.match(run):
            from . import service

            service.done_at_computer(line.user_id, line.link_id, run)


def gone(line: link.Line) -> None:
    """The line was lost. Whoever waits for it looks for the next one."""
    if line.hands:
        line.hands = False
        _stir()
