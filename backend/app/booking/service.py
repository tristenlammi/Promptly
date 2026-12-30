"""One booking at a time per person: what is kept of it, what the person says to
it, and what happens when it has ended.

The live part is in this process's memory (one uvicorn worker): :class:`Live`
holds the question that is open, the picture of the page, the saved logins that
"Which account?" shows, and who is looking. The row (``booking_runs``) holds
what the card needs after a reload, and never a picture or a login.

What the person says goes through the functions below and nowhere else, and each
of them asks for the run by the person's own id. A press carries the number of
the card it was made on, an answer the id of its question: an old one is refused.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app import background
from app.auth.models import User
from app.calendars import core as calendar
from app.database import SessionLocal

from . import hands, words
from .models import MOST_STEPS, WAITING, BookingDetails, BookingRun

logger = logging.getLogger("promptly.booking")

QUESTION_S = 12 * 3600.0
CARD_S = 30 * 60.0
#: How long a booking waits for a computer to come on.
COMPUTER_S = 30 * 60.0
#: Nobody has looked at the card for this long: it isn't on a screen.
UNSEEN_S = 4.0
REQUEST = {"what": 200, "place": 200, "when": 200, "for_whom": 120, "notes": 500, "url": 600}


class No(Exception):
    """Refused, with words for the person and an HTTP status."""

    def __init__(self, status: int, words_: str) -> None:
        super().__init__(words_)
        self.status = status


class Late(Exception):
    """Nobody answered in time."""


def now() -> datetime:
    return datetime.now(timezone.utc)


# ------------------------------------------------------------------ who may


async def may_book(db: AsyncSession, user: User) -> bool:
    """Grown-ups who live here. Not a child, not a guest, not someone an admin
    locked to one model."""
    from app.people.home import at_home

    if user.disabled or user.model_locked or user.study_level_lock in ("child", "teen"):
        return False
    return await at_home(db, user)


# ------------------------------------------------------------------ their details

_EMAIL = re.compile(r"^[^\s@<>\"']{1,64}@[^\s@<>\"']+\.[^\s@<>\"'.]{2,}$")


async def details(db: AsyncSession, user: User) -> dict[str, str]:
    """What they book with, and what the account knows where they haven't said."""
    row = await db.get(BookingDetails, user.id)
    settings = user.settings or {}
    return {
        "name": (row.name if row else "") or words.line(settings.get("display_name") or user.username, 120),
        "email": (row.email if row else "") or (user.email or ""),
        "phone": row.phone if row else "",
        "saved": "yes" if row and row.name and row.email and row.phone else "",
    }


def clean_details(name: str, email: str, phone: str) -> dict[str, str]:
    got = {"name": words.line(name, 120), "email": str(email or "").strip()[:254], "phone": words.phone(phone)}
    if len(got["name"]) < 2:
        raise No(422, "Write the name to book with.")
    if not _EMAIL.match(got["email"]):
        raise No(422, "That doesn't look like an email address.")
    if not got["phone"]:
        raise No(422, "That doesn't look like a phone number.")
    return got


async def save_details(db: AsyncSession, user: User, name: str, email: str, phone: str) -> dict[str, str]:
    got = clean_details(name, email, phone)
    row = await db.get(BookingDetails, user.id, with_for_update=True)
    if row is None:
        row = BookingDetails(user_id=user.id)
        db.add(row)
    row.name, row.email, row.phone = got["name"], got["email"], got["phone"]
    await db.commit()
    live = of_user(user.id)
    if live is not None and live.question and live.question.get("kind") == "details":
        live.answer({"kind": "details", **got})
        await live.put(state="working", question=None, doing="Getting ready")
    return {**got, "saved": "yes"}


# ------------------------------------------------------------------ a booking under way


class Live:
    def __init__(self, row: BookingRun, *, tz: str) -> None:
        self.id: uuid.UUID = row.id
        self.user_id: uuid.UUID = row.user_id
        self.conversation_id = row.conversation_id
        self.request: dict[str, Any] = dict(row.request)
        self.asked_at: datetime = row.created_at
        self.tz = tz
        self.state = "working"
        self.version = row.version
        self.steps: list[str] = []
        self.doing = ""
        self.question: dict[str, Any] | None = None
        self.card: dict[str, Any] | None = None
        self.result: dict[str, Any] | None = None
        self.event_id: uuid.UUID | None = None
        self.until: datetime | None = None
        self.ended_at: datetime | None = None
        # In memory only, never saved, logged or told to a model.
        self.picture: bytes | None = None
        self.logins: list[dict[str, str]] = []
        self.detail = ""  # what the computer said about a sign-in
        self.hands: hands.Hands | None = None
        #: The last button was pressed for them, or they did it themselves there.
        self.pressed = False
        self.waited = 0.0
        self.task: asyncio.Task | None = None
        self._answer: asyncio.Future | None = None
        self._changed = asyncio.Event()
        self._looking = 0
        self._seen = 0.0
        self._saving = asyncio.Lock()

    # ---- what is shown

    async def put(self, **fields: Any) -> None:
        """Something the card shows has changed: keep it, and tell who is looking."""
        for k, v in fields.items():
            setattr(self, k, v)
        self.version += 1
        self._stir()
        await self._save()

    async def step(self, said: str) -> None:
        """One more line of what is being done."""
        said = words.line(said, 120)
        if said and said != (self.steps[-1] if self.steps else ""):
            self.steps = [*self.steps, said][-MOST_STEPS:]
        await self.put(doing=said)

    def _stir(self) -> None:
        self._changed.set()
        self._changed = asyncio.Event()

    async def _save(self) -> None:
        async with self._saving:
            async with SessionLocal() as db:
                await db.execute(
                    update(BookingRun)
                    .where(BookingRun.id == self.id)
                    .values(
                        state=self.state, version=self.version, steps=self.steps, question=self.question, card=self.card, result=self.result,
                        event_id=self.event_id, computer=(self.hands.name if self.hands else "")[:80], ended_at=self.ended_at, updated_at=now(),
                    )
                )
                await db.commit()

    async def changed(self, after: int, timeout_s: float) -> None:
        """Until there is something newer than ``after``. Being asked is being seen."""
        self._looking += 1
        try:
            until = time.monotonic() + timeout_s
            while self.version <= after and (left := until - time.monotonic()) > 0:
                try:
                    await asyncio.wait_for(self._changed.wait(), timeout=left)
                except asyncio.TimeoutError:
                    break
        finally:
            self._looking -= 1
            self._seen = time.monotonic()

    def on_screen(self) -> bool:
        return self._looking > 0 or (self._seen > 0 and time.monotonic() - self._seen < UNSEEN_S)

    # ---- waiting for the person

    async def wait(self, state: str, timeout_s: float, **fields: Any) -> dict[str, Any]:
        """Shows them something and waits for what they say. The one place a
        booking waits for a person; nothing else is held meanwhile (the runner
        has let go of the computer's Claude, and no database connection is open)."""
        self._answer = asyncio.get_running_loop().create_future()
        answer = self._answer
        began = time.monotonic()
        try:
            await self.put(state=state, until=now() + timedelta(seconds=timeout_s), **fields)
            tell(self)
            return await asyncio.wait_for(answer, timeout=timeout_s)
        except asyncio.TimeoutError as e:
            raise Late() from e
        finally:
            self._answer = None
            self.until = None
            self.waited += time.monotonic() - began

    def answer(self, said: dict[str, Any]) -> None:
        """The first answer is the only one."""
        waiting, self._answer = self._answer, None
        if waiting is None or waiting.done():
            raise No(409, "That has been answered already.")
        waiting.set_result(said)

    @property
    def open_question(self) -> bool:
        return self._answer is not None and not self._answer.done()


_live: dict[uuid.UUID, Live] = {}
#: Bookings that have ended stay here a little, so a card that is open hears it.
KEEP_S = 120.0


def reset() -> None:
    """Tests."""
    for live in _live.values():
        if live.task is not None:
            live.task.cancel()
    _live.clear()


def of_user(user_id: uuid.UUID) -> Live | None:
    return next((x for x in _live.values() if x.user_id == user_id and x.ended_at is None), None)


def live_of(user_id: uuid.UUID, run_id: uuid.UUID) -> Live | None:
    live = _live.get(run_id)
    return live if live is not None and live.user_id == user_id else None


# ------------------------------------------------------------------ beginning


def clean_request(raw: dict[str, Any]) -> dict[str, str]:
    got = {k: words.line(raw.get(k), most) for k, most in REQUEST.items()}
    got["url"] = words.link(got["url"])
    return {k: v for k, v in got.items() if v}


async def start(db: AsyncSession, user: User, *, conversation_id: uuid.UUID | None, message_id: uuid.UUID | None, request: dict[str, Any]) -> BookingRun:
    """Begins one. Only ever because of a message this person sent, or their own
    press on "Start again"."""
    if not await may_book(db, user):
        raise No(403, "Booking isn't available on this account.")
    wanted = clean_request(request)
    if not wanted.get("what") or not wanted.get("when"):
        raise No(422, "Say what to book and when.")
    if not wanted.get("place") and not wanted.get("url"):
        raise No(422, "Say where to book: the name of the place, or its website.")
    before = of_user(user.id)
    if before is not None:
        # "Make it Thursday instead", while the card for Wednesday is open.
        if before.state in WAITING and before.conversation_id == conversation_id and not before.pressed:
            await stop(user.id, before.id, why="You asked for something else.")
        else:
            raise No(409, "A booking is already under way. It has to finish first, or be stopped on its card.")
    # Left over from a server that went down hard.
    await db.execute(update(BookingRun).where(BookingRun.user_id == user.id, BookingRun.ended_at.is_(None)).values(state="interrupted", ended_at=now(), question=None))
    row = BookingRun(user_id=user.id, conversation_id=conversation_id, message_id=message_id, request=wanted)
    db.add(row)
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise No(409, "A booking is already under way.") from e
    await db.refresh(row)
    _go(row, user)
    return row


def _go(row: BookingRun, user: User) -> Live:
    from . import runner

    live = Live(row, tz=calendar.user_tz(user))
    _live[row.id] = live
    live.task = background.spawn(runner.run(live), name=f"booking-{row.id}")
    return live


async def again(db: AsyncSession, user: User, run_id: uuid.UUID) -> dict[str, Any]:
    """The same wish once more, on the same card."""
    row = await _mine(db, user.id, run_id)
    if row.ended_at is None or row.state == "booked":
        raise No(409, "This one can't be started again.")
    if (row.result or {}).get("pressed"):
        raise No(409, "The button was already pressed for this one. Ask the place whether it worked before you book again.")
    if not await may_book(db, user):
        raise No(403, "Booking isn't available on this account.")
    if of_user(user.id) is not None:
        raise No(409, "A booking is already under way.")
    row.state, row.ended_at, row.question, row.card, row.result, row.steps = "working", None, None, None, None, []
    row.version += 1
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise No(409, "A booking is already under way.") from e
    await db.refresh(row)
    return view_live(_go(row, user))


# ------------------------------------------------------------------ what the person says


def _open(user_id: uuid.UUID, run_id: uuid.UUID) -> Live:
    live = live_of(user_id, run_id)
    if live is None:
        raise No(404, "Not found")
    if live.ended_at is not None or not live.open_question:
        raise No(409, "That has been answered already.")
    return live


async def press(user_id: uuid.UUID, run_id: uuid.UUID, version: int) -> dict[str, Any]:
    """**Book it.** The only way in to an approval: this person, this booking,
    the card that is open now."""
    live = _open(user_id, run_id)
    if live.state != "ready" or not live.card or live.card.get("version") != version:
        raise No(409, "That card is no longer the current one. Look at it again before you book.")
    live.answer({"kind": "press", "version": version})
    await live.put(state="booking", doing="Booking it")
    return view_live(live)


async def answer(user_id: uuid.UUID, run_id: uuid.UUID, *, question: str, choice: str | None, text: str) -> dict[str, Any]:
    live = _open(user_id, run_id)
    text = words.line(text, 500)
    if live.state == "ready":
        if not live.card or question != live.card.get("id"):
            raise No(409, "That card is no longer the current one.")
        live.answer({"kind": "no", "text": text})
        await live.put(state="working", card=None, doing="Looking again")
        return view_live(live)
    q = live.question or {}
    if live.state not in ("asking", "yours") or question != q.get("id"):
        raise No(409, "That question is no longer open.")
    kind = q.get("kind")
    if kind in ("details", "computer"):
        raise No(409, "That isn't answered here.")
    if live.state == "yours" or kind == "login":
        ids = {x["id"] for x in live.logins} if kind == "login" else set()
        if choice not in ids | {"no", "self"}:
            raise No(422, "Choose one of them.")
    elif kind in ("times", "press", "check"):
        if choice not in {o["id"] for o in q.get("options") or []} | ({"none"} if kind == "times" else set()):
            raise No(422, "Choose one of them.")
    elif choice is not None:
        picked = next((o["text"] for o in q.get("options") or [] if o["id"] == choice), None)
        if picked is None:
            raise No(422, "Choose one of them.")
        text = picked
    elif not text:
        raise No(422, "Write an answer first.")
    live.answer({"kind": "answer", "choice": choice, "text": text})
    await live.put(state="working", question=None, logins=[], detail="", doing="Going on")
    return view_live(live)


async def done(user_id: uuid.UUID, run_id: uuid.UUID) -> dict[str, Any]:
    """"I've done it"."""
    live = _open(user_id, run_id)
    if live.state != "yours":
        raise No(409, "There is nothing to do right now.")
    if live.hands is not None:
        await live.hands.hide()
    if live.state != "yours":
        raise No(409, "That has been answered already.")
    live.answer({"kind": "done"})
    await live.put(state="working", question=None, logins=[], detail="", doing="Going on")
    return view_live(live)


def doing_at(user_id: uuid.UUID, link_id: uuid.UUID, run: str) -> hands.Computer | None:
    """The booking that this computer is doing for its own owner."""
    live = of_user(user_id)
    doing = live.hands if live is not None else None
    return doing if isinstance(doing, hands.Computer) and doing.run == run and doing.link_id == link_id else None


async def window_is(user_id: uuid.UUID, doing: hands.Computer, *, seen: bool, held: bool) -> None:
    """The booking window came up or went, or they took it over (``hand_window``)."""
    live = of_user(user_id)
    changed = held != doing.held
    doing.seen, doing.held = seen, held
    if live is not None and changed and live.state in ("working", "booking"):
        await live.put()


def done_at_computer(user_id: uuid.UUID, link_id: uuid.UUID, run: str) -> None:
    """"Done" in the booking window (``hand_done``). Counts for the booking that
    computer is doing for its own owner, and for nothing but a "yours to do"."""
    live = of_user(user_id)
    doing = doing_at(user_id, link_id, run)
    if live is None or doing is None:
        return
    doing.shown = False
    if live.state == "yours" and live.open_question:
        live.answer({"kind": "done"})
        background.spawn(live.put(state="working", question=None, logins=[], detail="", doing="Going on"), name="booking-done")


async def show(user_id: uuid.UUID, run_id: uuid.UUID) -> None:
    """The booking window comes forward at the computer: for what is theirs to do
    there, or else to look on while it goes on."""
    live = live_of(user_id, run_id)
    if live is None:
        raise No(404, "Not found")
    theirs = live.state == "yours"
    if live.ended_at is not None or live.hands is None or not await live.hands.show(there(live) if theirs else "", watch=not theirs):
        raise No(409, "Your computer isn't there right now.")


def there(live: Live) -> str:
    """What they are asked to do, as it's said in that very window."""
    said = str((live.question or {}).get("text") or "")
    return said.removesuffix(" at your computer").removesuffix(" on your computer")


async def watch(user_id: uuid.UUID, run_id: uuid.UUID, after: int, timeout_s: float) -> tuple[int, bytes] | None:
    """The page while it works, for its owner's card. Nothing of it is kept."""
    live = live_of(user_id, run_id)
    if live is None or live.ended_at is not None:
        raise No(404, "Not found")
    if live.hands is None:
        await asyncio.sleep(1.0)
        return None
    return await live.hands.watch(after, timeout_s)


async def stop(user_id: uuid.UUID, run_id: uuid.UUID, *, why: str = "You stopped it.") -> dict[str, Any]:
    live = live_of(user_id, run_id)
    if live is None:
        raise No(404, "Not found")
    if live.ended_at is None:
        task, live.task = live.task, None
        # It is over from here on, whatever the runner still says.
        await end(live, "stopped", {"why": "You stopped it just after the button was pressed. Ask the place whether it's booked." if live.pressed else why})
        if task is not None and task is not asyncio.current_task():
            task.cancel()
    return view_live(live)


# ------------------------------------------------------------------ ending


async def end(live: Live, state: str, result: dict[str, Any]) -> None:
    if live.ended_at is not None:
        return
    live.ended_at = now()
    live._answer = None
    if live.pressed:
        result = {**result, "pressed": True}
    await live.put(state=state, question=None, result=result, logins=[], detail="", doing="", until=None)
    if live.hands is not None:
        live.hands.forget()
        background.spawn(live.hands.end(), name="booking-close")
    if state != "stopped":
        tell(live)
    background.spawn(_forget(live), name="booking-forget")


async def _forget(live: Live) -> None:
    await asyncio.sleep(KEEP_S)
    if _live.get(live.id) is live:
        _live.pop(live.id, None)


async def close_interrupted() -> int:
    """At boot: whatever was open when the server stopped is over, and says so."""
    async with SessionLocal() as db:
        rows = list((await db.execute(select(BookingRun).where(BookingRun.ended_at.is_(None)))).scalars())
        for row in rows:
            pressed = bool((row.card or {}).get("pressed"))
            row.state, row.ended_at, row.question = "interrupted", now(), None
            row.version += 1
            row.result = {
                "why": "Promptly restarted just after the button was pressed. Ask the place whether it's booked." if pressed else "Promptly restarted in the middle of it. Nothing was booked.",
                **({"pressed": True} if pressed else {}),
            }
        await db.commit()
        return len(rows)


# ------------------------------------------------------------------ telling them


def tell(live: Live) -> None:
    """A push, unless the card is on an open screen. It never says what or where."""
    background.spawn(_tell(live, live.version, live.state), name="booking-tell")


SAYS = {
    "asking": ("Your booking needs you", "There's a question in the chat."),
    "yours": ("Your booking needs you", "There's something to do at your computer."),
    "ready": ("Your booking needs you", "It's ready for you to look at."),
    "booked": ("It's booked", "The details are in the chat."),
    "none": ("Your booking needs you", "It couldn't be done online."),
    "failed": ("Your booking needs you", "It didn't work out."),
    "expired": ("Your booking ran out of time", "You can start it again in the chat."),
}


async def _tell(live: Live, version: int, state: str) -> None:
    await asyncio.sleep(2.0)
    if live.version != version or live.on_screen() or state not in SAYS:
        return
    from app.notifications.dispatch import notify_user

    title, body = SAYS[state]
    await notify_user(
        user_id=live.user_id, category="booking", title=title, body=body,
        url=f"/chat/{live.conversation_id}" if live.conversation_id else "/",
        tag=f"booking:{live.id}", until=live.until,
    )


# ------------------------------------------------------------------ what the card gets


def _out(*, id_: uuid.UUID, state: str, version: int, computer: str, request: dict, steps: list, question: Any, card: Any, result: Any, event_id: Any, created_at: datetime, ended_at: datetime | None) -> dict[str, Any]:
    return {
        "id": str(id_), "state": state, "version": version, "computer": computer, "request": request, "steps": steps, "doing": steps[-1] if steps else "",
        "question": question, "card": card, "result": result, "event": f"/calendar/?event={event_id}" if event_id else None, "picture": None, "until": None,
        "computer_here": False, "held": False, "created_at": created_at.isoformat(), "ended_at": ended_at.isoformat() if ended_at else None,
    }


def view_row(row: BookingRun) -> dict[str, Any]:
    return _out(
        id_=row.id, state=row.state, version=row.version, computer=row.computer, request=row.request, steps=row.steps, question=row.question, card=row.card,
        result=row.result, event_id=row.event_id, created_at=row.created_at, ended_at=row.ended_at,
    )


def view_live(live: Live) -> dict[str, Any]:
    question = live.question
    if question and question.get("kind") == "login":
        question = {**question, "logins": live.logins}
    if question and live.detail:
        question = {**question, "detail": live.detail}
    out = _out(
        id_=live.id, state=live.state, version=live.version, computer=live.hands.name if live.hands else "", request=live.request, steps=live.steps,
        question=question, card=live.card, result=live.result, event_id=live.event_id, created_at=live.asked_at, ended_at=live.ended_at,
    )
    out["doing"] = live.doing or out["doing"]
    out["computer_here"] = bool(live.hands and live.hands.here())
    out["held"] = bool(live.hands and live.hands.held)
    out["until"] = live.until.isoformat() if live.until else None
    out["picture"] = live.card.get("version") if live.card and live.picture else live.version if live.picture and (question or {}).get("kind") == "press" else None
    return out


async def _mine(db: AsyncSession, user_id: uuid.UUID, run_id: uuid.UUID) -> BookingRun:
    row = await db.scalar(select(BookingRun).where(BookingRun.id == run_id, BookingRun.user_id == user_id))
    if row is None:
        raise No(404, "Not found")
    return row


async def view(db: AsyncSession, user_id: uuid.UUID, run_id: uuid.UUID) -> dict[str, Any]:
    live = live_of(user_id, run_id)
    return view_live(live) if live is not None else view_row(await _mine(db, user_id, run_id))


# ------------------------------------------------------------------ what the chat knows of it later


def _note(row: BookingRun) -> str:
    """One line for the chat's history. Only the person's own wish and what this
    server checked itself: nothing a page wrote."""
    r = row.result or {}
    what = words.line(f"{row.request.get('what', 'an appointment')} at {row.request.get('place') or 'the place'}", 200)
    card = row.card or {}
    at = f"{card.get('long_day')}, {card.get('time')}" if card.get("time") else ""
    if row.state == "booked":
        ref = re.sub(r"[^A-Za-z0-9 #\-_/]", "", str(r.get("reference") or ""))[:40]
        return f"[Booking, {what}: booked for {at}{f', reference {ref}' if ref else ''}{'. It is in their calendar' if row.event_id else ''}.]"
    if row.ended_at is None:
        return f"[Booking, {what}: still under way on its card. Nothing is booked yet.]"
    if r.get("pressed"):
        return f"[Booking, {what}: the button was pressed, but it isn't known whether it worked. They were told to ask the place.]"
    call = words.phone(r.get("phone"))
    said = {"none": "couldn't be booked online", "stopped": "they stopped it", "expired": "it ran out of time", "interrupted": "it was cut short"}.get(row.state, "it didn't work out")
    return f"[Booking, {what}: {said}{f'. Their phone number: {call}' if call else ''}. Nothing was booked.]"


async def notes(db: AsyncSession, user_id: uuid.UUID, messages: Any) -> dict[uuid.UUID, str]:
    """What came of the bookings these replies began, by reply."""
    ids: dict[uuid.UUID, uuid.UUID] = {}
    for m in messages:
        for call in m.tool_calls or []:
            raw = (call.get("meta") or {}).get("booking") if isinstance(call, dict) else None
            try:
                ids[uuid.UUID(str(raw))] = m.id
            except ValueError:
                continue
    if not ids:
        return {}
    rows = (await db.execute(select(BookingRun).where(BookingRun.id.in_(ids), BookingRun.user_id == user_id))).scalars()
    return {ids[r.id]: _note(r) for r in rows}
